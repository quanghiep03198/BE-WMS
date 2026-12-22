import childProcess from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { IsolatedContainers, validateIsolatedNetwork } from './isolated-network'
import { buildBatchStatement } from './sql-jsonl-import'

jest.setTimeout(60_000)

describe('isolated test database infrastructure', () => {
	let containers: IsolatedContainers
	let redisPassword: string | undefined

	function dockerExec(container: string, ...args: string[]): string {
		validateIsolatedNetwork(containers)
		const env = { ...process.env }
		for (const key of Object.keys(env)) {
			if (
				['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH'].includes(
					key.toUpperCase()
				)
			)
				delete env[key]
		}
		delete env.FINISHED_GOODS_TEST_REDIS_PASSWORD
		if (container === containers.runner && redisPassword) env.FINISHED_GOODS_TEST_REDIS_PASSWORD = redisPassword
		return childProcess
			.execFileSync(
				'docker',
				[
					'--host',
					'npipe:////./pipe/docker_engine',
					'exec',
					...(container === containers.runner && redisPassword
						? ['--env', 'FINISHED_GOODS_TEST_REDIS_PASSWORD']
						: []),
					container,
					...args
				],
				{ env, encoding: 'utf8' }
			)
			.trim()
	}

	function redis(...args: string[]): string {
		return dockerExec(
			containers.redis,
			'sh',
			'-c',
			'export REDISCLI_AUTH="$FINISHED_GOODS_TEST_REDIS_PASSWORD"; exec redis-cli -h 127.0.0.1 "$@"',
			'--',
			...args
		)
	}

	function mongo(script: string, replica = false): string {
		return dockerExec(
			containers.mongoMembers[0],
			'mongosh',
			'--quiet',
			...(replica
				? ['mongodb://127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019/warehouse_test?replicaSet=fg_test']
				: ['--host', '127.0.0.1', '--port', '27017']),
			'--eval',
			script
		)
	}

	function sql(database: 'master' | 'finished_goods_test' | 'wuerp_vnrd_test', query: string): string {
		return dockerExec(
			containers.mssql,
			'/bin/bash',
			'-c',
			'exec /opt/mssql-tools18/bin/sqlcmd -S 127.0.0.1 -U sa -P "$MSSQL_SA_PASSWORD" -C -b -h -1 -d "$1" -Q "$2"',
			'--',
			database,
			query
		)
	}

	function applyReviewedSchema(
		directory: string,
		file: string,
		table: string,
		indexes: number,
		hash: string,
		database: 'finished_goods_test' | 'wuerp_vnrd_test' = 'finished_goods_test'
	): void {
		const source = readFileSync(path.join(directory, file), 'utf8')
		if (createHash('sha256').update(source).digest('hex') !== hash)
			throw new Error(`Schema script ${file} has changed and requires a safety review`)
		const directive = database === 'finished_goods_test' ? /^USE DV_DATA_LAKE;\s*/i : /^USE wuerp_vnrd;\s*/i
		if (!directive.test(source)) throw new Error(`Unexpected database directive in ${file}`)
		const script = source.replace(directive, '').replace(/^\s*GO\s*$/gim, '')
		if (/\bUSE\s+|\b(?:DV_DATA_LAKE|wuerp_vnrd)\s*\./i.test(script) || /^\s*:/m.test(script))
			throw new Error(`Unsafe database directive in ${file}`)

		const exists = sql(database, `SET NOCOUNT ON; SELECT IIF(OBJECT_ID(N'dbo.${table}', N'U') IS NULL, 0, 1);`)
		if (exists.trim() === '0') sql(database, script)
		expect(
			sql(
				database,
				`SET NOCOUNT ON;
				SELECT COUNT(*) FROM sys.indexes
				WHERE object_id = OBJECT_ID(N'dbo.${table}', N'U') AND index_id > 0;`
			).trim()
		).toBe(String(indexes))
	}

	beforeAll(async () => {
		const project = process.env.FINISHED_GOODS_TEST_PROJECT
		if (!project || !/^finished-goods-test-[a-z0-9][a-z0-9-]*$/.test(project))
			throw new Error('FINISHED_GOODS_TEST_PROJECT must identify the isolated test project')
		containers = {
			project,
			gateway: `${project}-gateway-1`,
			mongoMembers: [1, 2, 3].map((index) => `${project}-mongo${index}-1`),
			mssql: `${project}-mssql-1`,
			redis: `${project}-redis-1`,
			runner: `${project}-runner-1`
		}
		mongo(`
			const expected = ['127.0.0.1:27017', '127.0.0.1:27018', '127.0.0.1:27019'];
			let current;
			try {
				current = db.adminCommand({replSetGetConfig: 1});
			} catch (error) {
				if (error.code !== 94) throw error;
			}
			if (!current) {
				const result = db.adminCommand({replSetInitiate: {
					_id: 'fg_test', members: expected.map((host, _id) => ({_id, host}))
				}});
				if (!result.ok) throw new Error('Replica initialization failed');
			} else if (current.config._id !== 'fg_test' ||
				JSON.stringify(current.config.members.map((member) => member.host).sort()) !== JSON.stringify(expected.sort())) {
				throw new Error('Unexpected replica configuration');
			}
			print('configured');
		`)

		const deadline = Date.now() + 45_000
		while (Date.now() < deadline) {
			const status = mongo(`
				const result = db.adminCommand({replSetGetStatus: 1});
				print(result.ok && result.members.filter((member) => member.stateStr === 'PRIMARY').length === 1 &&
					result.members.filter((member) => member.stateStr === 'SECONDARY').length === 2 ? 'ready' : 'waiting');
			`)
			if (status === 'ready') {
				redisPassword = dockerExec(
					containers.redis,
					'sh',
					'-c',
					'test -n "$FINISHED_GOODS_TEST_REDIS_PASSWORD" && printf %s "$FINISHED_GOODS_TEST_REDIS_PASSWORD"'
				)
				if (!redisPassword) throw new Error('Isolated Redis test password is required')
				return
			}
			await new Promise<void>((resolve) => setTimeout(resolve, 500))
		}
		throw new Error('MongoDB replica set did not elect one primary and two secondaries')
	})

	it('commits and aborts transactions in the isolated MongoDB replica set', () => {
		const id = randomUUID()
		const result = mongo(
			`
			const session = db.getMongo().startSession();
			const collection = session.getDatabase('warehouse_test').getCollection('isolation_probe');
			const id = ${JSON.stringify(id)};
			try {
				session.startTransaction();
				collection.insertOne({_id: id, state: 'aborted'});
				session.abortTransaction();
				if (collection.findOne({_id: id})) throw new Error('Aborted transaction persisted');
				session.startTransaction();
				collection.insertOne({_id: id, state: 'committed'});
				session.commitTransaction();
				if (collection.findOne({_id: id})?.state !== 'committed') throw new Error('Committed transaction missing');
				print('committed-and-aborted');
			} finally {
				collection.deleteOne({_id: id});
				session.endSession();
			}
		`,
			true
		)
		expect(result).toBe('committed-and-aborted')
	})

	it('round-trips an isolated Redis fixture and deletes only its own key', () => {
		const key = `fg-test:${randomUUID()}`
		try {
			expect(redis('SET', key, 'test')).toBe('OK')
			expect(redis('GET', key)).toBe('test')
		} finally {
			redis('DEL', key)
		}
	})

	it('accepts the required nonempty test password with both application Redis clients', () => {
		const result = dockerExec(
			containers.runner,
			'node',
			'-e',
			`
			const Redis = require('ioredis');
			const { createRequire } = require('node:module');
			const { createClient } = createRequire(require.resolve('@keyv/redis'))('@redis/client');
			const password = process.env.FINISHED_GOODS_TEST_REDIS_PASSWORD;
			if (!password) throw new Error('FINISHED_GOODS_TEST_REDIS_PASSWORD is required');
			const io = new Redis({
				host: '127.0.0.1', port: 6379, password,
				lazyConnect: true, retryStrategy: null, connectTimeout: 2000
			});
			const client = createClient({
				socket: { host: '127.0.0.1', port: 6379, reconnectStrategy: false, connectTimeout: 2000 },
				password
			});
			let clientError = false;
			io.on('error', () => { clientError = true; });
			client.on('error', () => { clientError = true; });
			(async () => {
				let stage = 'ioredis';
				try {
					await io.connect();
					if (await io.ping() !== 'PONG') throw new Error('ioredis ping failed');
					stage = 'node-redis';
					await client.connect();
					if (await client.ping() !== 'PONG') throw new Error('node-redis ping failed');
					if (clientError) throw new Error('Redis client emitted an error');
					process.stdout.write('both-connected');
				} catch (error) {
					process.stderr.write(stage + ' could not connect and ping the isolated Redis server\\n');
					process.exitCode = 1;
				} finally {
					io.disconnect();
					if (client.isOpen) await client.disconnect();
				}
			})();
			`
		)
		expect(result).toBe('both-connected')
	})

	it('verifies SQL JSONL import conflict detection, idempotency and rollback in the isolated database', () => {
		const statement = buildBatchStatement({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }, [
			{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true },
			{ name: 'device_name', type: 'nvarchar', maxLength: 1000, precision: 0, scale: 0, identity: false },
			{ name: 'isactive', type: 'char', maxLength: 1, precision: 0, scale: 0, identity: false },
			{ name: 'created', type: 'datetime', maxLength: 8, precision: 23, scale: 3, identity: false }
		]).replaceAll("'", "''")
		const rows = JSON.stringify([
			{ id: -2147483648, device_name: 'SYNTHETIC-TEST', isactive: 'Y', created: '2020-01-02T03:04:05.000' }
		])
		const conflict = JSON.stringify([
			{ id: -2147483648, device_name: 'synthetic-test', isactive: 'Y', created: '2020-01-02T03:04:05.000' }
		])
		const result = sql(
			'finished_goods_test',
			`SET NOCOUNT ON;
			SET XACT_ABORT OFF;
			IF DB_NAME() <> N'finished_goods_test' OR CONVERT(nvarchar(128), SERVERPROPERTY(N'MachineName')) <> HOST_NAME()
				THROW 50000, N'Unexpected test SQL endpoint', 1;
			IF EXISTS (SELECT 1 FROM dbo.dv_rfidreader WHERE id = -2147483648)
				THROW 50000, N'Synthetic key already exists', 1;
			BEGIN TRANSACTION;
			DECLARE @result TABLE(inserted int, checked int);
			INSERT INTO @result EXEC sp_executesql N'${statement}', N'@rows nvarchar(max)', @rows=N'${rows}';
			IF NOT EXISTS (SELECT 1 FROM @result WHERE inserted=1 AND checked=1) THROW 50003, N'Insert failed', 1;
			DELETE FROM @result;
			INSERT INTO @result EXEC sp_executesql N'${statement}', N'@rows nvarchar(max)', @rows=N'${rows}';
			IF NOT EXISTS (SELECT 1 FROM @result WHERE inserted=0 AND checked=1) THROW 50004, N'Reimport failed', 1;
			BEGIN TRY
				EXEC sp_executesql N'${statement}', N'@rows nvarchar(max)', @rows=N'${conflict}';
				THROW 50005, N'Conflict was not detected', 1;
			END TRY
			BEGIN CATCH
				IF ERROR_NUMBER() <> 50001 THROW;
			END CATCH;
			ROLLBACK TRANSACTION;
			IF EXISTS (SELECT 1 FROM dbo.dv_rfidreader WHERE id=-2147483648) THROW 50007, N'Rollback failed', 1;
			SELECT N'verified';`
		)
		expect(result).toBe('verified')
	})

	it('captures a test database insert through SQL Server CDC', () => {
		sql('master', "IF DB_ID(N'finished_goods_test') IS NULL CREATE DATABASE finished_goods_test;")
		sql(
			'finished_goods_test',
			`
			IF (SELECT is_cdc_enabled FROM sys.databases WHERE database_id = DB_ID()) = 0
				EXEC sys.sp_cdc_enable_db;
			IF OBJECT_ID(N'dbo.integration_cdc_probe', N'U') IS NULL
				CREATE TABLE dbo.integration_cdc_probe (id uniqueidentifier NOT NULL PRIMARY KEY, value int NOT NULL);
			IF (SELECT is_tracked_by_cdc FROM sys.tables WHERE object_id = OBJECT_ID(N'dbo.integration_cdc_probe')) = 0
				EXEC sys.sp_cdc_enable_table @source_schema = N'dbo', @source_name = N'integration_cdc_probe',
					@role_name = NULL;
			`
		)
		const result = sql(
			'finished_goods_test',
			`
			SET NOCOUNT ON;
			DECLARE @id uniqueidentifier = NEWID();
			BEGIN TRY
				INSERT INTO dbo.integration_cdc_probe (id, value) VALUES (@id, 1);
				DECLARE @deadline datetime2 = DATEADD(second, 30, SYSUTCDATETIME());
				WHILE NOT EXISTS (SELECT 1 FROM cdc.dbo_integration_cdc_probe_CT WHERE id = @id AND __$operation = 2)
					AND SYSUTCDATETIME() < @deadline
					WAITFOR DELAY '00:00:00.500';
				IF NOT EXISTS (SELECT 1 FROM cdc.dbo_integration_cdc_probe_CT WHERE id = @id AND __$operation = 2)
					THROW 50000, 'CDC insert was not captured before timeout', 1;
				DELETE FROM dbo.integration_cdc_probe WHERE id = @id;
				PRINT 'cdc-captured';
			END TRY
			BEGIN CATCH
				DELETE FROM dbo.integration_cdc_probe WHERE id = @id;
				THROW;
			END CATCH;
			`
		)
		expect(result).toBe('cdc-captured')
	})

	it('creates the supplied finished-goods SQL tables in the isolated test database', () => {
		const migrations = path.join(process.cwd(), 'src', 'databases', 'migrations', 'sql')
		const tables = [
			{
				file: 'dv_InvRFIDrecorddet.sql',
				table: 'dv_InvRFIDrecorddet',
				indexes: 1,
				hash: 'dee3ff899857a4008f32b41589023691e9076c062db8918aa8c6d5876a0b891d'
			},
			{
				file: 'dv_InvRFIDrecorddet_backup_Daily.sql',
				table: 'dv_InvRFIDrecorddet_backup_Daily',
				indexes: 6,
				hash: 'b223c7cf2f1a87bf899a7b63971cf48fa5ae66c7f854cfdf1e61ad46ac585372'
			},
			{
				file: 'dv_rfidmatchmst_cust.sql',
				table: 'dv_rfidmatchmst_cust',
				indexes: 3,
				hash: '8e4b006c32af07d91205a4e315e4482b63ebcaf331f8f58ebd42142168acc8c8'
			}
		]

		for (const { file, table, indexes, hash } of tables) applyReviewedSchema(migrations, file, table, indexes, hash)
		sql(
			'finished_goods_test',
			`
			IF COL_LENGTH(N'dbo.dv_rfidmatchmst_cust', N'sync_id') IS NULL
				ALTER TABLE dbo.dv_rfidmatchmst_cust ADD sync_id NVARCHAR(50) NULL;
			`
		)
		expect(
			sql(
				'finished_goods_test',
				`SET NOCOUNT ON;
				SELECT COUNT(*) FROM sys.columns
				WHERE object_id = OBJECT_ID(N'dbo.dv_rfidmatchmst_cust', N'U') AND name = N'sync_id'
					AND TYPE_NAME(system_type_id) = N'nvarchar' AND max_length = 100 AND is_nullable = 1;`
			).trim()
		).toBe('1')
	})

	it('matches the additional supplied SQL tables and named PackingPlan indexes', () => {
		const directory = path.join(process.cwd(), 'src', 'databases', 'migrations', 'sql')
		const tables = [
			{
				file: 'dv_invprodmst.sql',
				table: 'dv_invprodmst',
				indexes: 4,
				hash: 'f93fb163d58d9b38911deee2236e81bc412674820ed55705131a1c9400ca7b62'
			},
			{
				file: 'dv_defective_goods.sql',
				table: 'dv_defective_goods',
				indexes: 1,
				hash: 'dadb99e238896a141958b9c3a7732cb3427fd4f55a02e1024fc7b3a5d8eeddc4'
			},
			{
				file: 'PackingPlan.sql',
				table: 'PackingPlan',
				indexes: 3,
				hash: '786e75942d9bf560277dbaf0ba69793efa942c11f9a4d63c274fbdd27c52450b'
			}
		]
		for (const { file, table, indexes, hash } of tables) applyReviewedSchema(directory, file, table, indexes, hash)

		const result = sql(
			'finished_goods_test',
			`
			SET NOCOUNT ON;
			SELECT
				IIF(OBJECT_ID(N'dbo.dv_invprodmst', N'U') IS NOT NULL, 1, 0),
				IIF(OBJECT_ID(N'dbo.dv_defective_goods', N'U') IS NOT NULL, 1, 0),
				IIF(COL_LENGTH(N'dbo.dv_defective_goods', N'sync_id') = 100, 1, 0),
				IIF(OBJECT_ID(N'dbo.PackingPlan', N'U') IS NOT NULL, 1, 0),
				(SELECT COUNT(*) FROM sys.indexes
				 WHERE object_id = OBJECT_ID(N'dbo.PackingPlan', N'U')
				 AND name IN (N'IX_PackingPlan_po_size_factory', N'IX_PackingPlan_factory_po_size'));
			`
		)
		expect(result.trim().split(/\s+/).map(Number)).toEqual([1, 1, 1, 1, 2])
	})

	it('creates the supplied shoe style color table in an isolated ERP test database', () => {
		sql('master', "IF DB_ID(N'wuerp_vnrd_test') IS NULL CREATE DATABASE wuerp_vnrd_test;")
		applyReviewedSchema(
			path.join(process.cwd(), 'src', 'databases', 'migrations', 'sql'),
			'ta_shoestylecolor.sql',
			'ta_shoestylecolor',
			0,
			'8a0569c7cc795f3ecd09b938852dbb97d0a102e7b0291d618eb8f3029e1ecb09',
			'wuerp_vnrd_test'
		)
		expect(sql('master', "SET NOCOUNT ON; SELECT IIF(DB_ID(N'wuerp_vnrd_test') IS NULL, 0, 1);").trim()).toBe('1')
		expect(
			sql(
				'wuerp_vnrd_test',
				"SET NOCOUNT ON; SELECT IIF(OBJECT_ID(N'dbo.ta_shoestylecolor', N'U') IS NULL, 0, 1);"
			).trim()
		).toBe('1')
	})

	it('runs exchange, concurrency, rollback and transaction ID integration suites in the isolated runner', () => {
		const reportPath = `/tmp/fg-exchange-${randomUUID()}.json`
		try {
			dockerExec(
				containers.runner,
				'env',
				'NODE_ENV=test',
				'RUN_ISOLATED_INTEGRATION_TESTS=1',
				'node',
				'node_modules/jest/bin/jest.js',
				'--runInBand',
				'--json',
				'--outputFile',
				reportPath,
				'--runTestsByPath',
				'src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts',
				'src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/stock-transaction-concurrency.integration.spec.ts',
				'src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/stock-transaction-rollback.integration.spec.ts',
				'src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/stock-transaction-id-mongo.generator.integration.spec.ts'
			)
			const result = dockerExec(
				containers.runner,
				'node',
				'-e',
				'process.stdout.write(require("node:fs").readFileSync(process.argv[1], "utf8"))',
				reportPath
			)
			const report = JSON.parse(result) as {
				numPassedTests: number
				numFailedTests: number
				numPendingTests: number
			}
			expect(report.numPassedTests).toBeGreaterThan(0)
			expect(report.numFailedTests).toBe(0)
			expect(report.numPendingTests).toBe(0)
			console.info(`Finished-goods integration: ${report.numPassedTests} tests passed`)
		} finally {
			dockerExec(
				containers.runner,
				'node',
				'-e',
				'const fs = require("node:fs"); if (fs.existsSync(process.argv[1])) fs.unlinkSync(process.argv[1])',
				reportPath
			)
		}
	}, 180_000)
})
