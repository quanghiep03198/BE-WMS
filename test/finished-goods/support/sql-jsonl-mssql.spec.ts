import fs from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { assertIsolatedRuntime } from './isolated-runtime'
import { assertRunnerWriteTarget } from './test-environment'

type MockRequestInputs = Record<string, unknown>

const mockState = {
	log: [] as string[],
	machineName: 'aaaaaaaaaaaa',
	database: 'finished_goods_test',
	databasePresent: false,
	tablePresent: false,
	statements: [] as { text: string; inputs: MockRequestInputs }[],
	recordsets: undefined as unknown[][] | undefined,
	query(text: string, inputs: MockRequestInputs): unknown[] {
		this.statements.push({ text, inputs })
		if (text.includes("SERVERPROPERTY('MachineName')")) {
			this.log.push('identity')
			return [{ database: this.database, machineName: this.machineName }]
		}
		if (text.includes('CREATE DATABASE')) {
			this.log.push(`create-database:${String(inputs.name)}`)
			this.databasePresent = true
			return []
		}
		if (text.includes('DB_ID(@name)')) {
			this.log.push('probe-database')
			return [{ present: this.databasePresent }]
		}
		if (text.includes('OBJECT_ID')) {
			this.log.push('probe-table')
			return [{ present: this.tablePresent }]
		}
		if (text.includes('DECLARE @target')) {
			this.log.push('synthetic-target')
			this.recordsets = [[{ inserted: 1, checked: 1, conflicts: 0 }], [{ id: 1 }]]
			return this.recordsets[0]
		}
		if (text.includes('INSERT INTO #fg_import_expected')) {
			this.log.push('insert:stage')
			return [{ staged: (JSON.parse(String(inputs.rows)) as unknown[]).length }]
		}
		if (text.includes('COUNT_BIG(*)')) {
			this.log.push('count')
			return [{ count: 0 }]
		}
		if (text.includes('AS conflicts')) {
			this.log.push('insert:destination')
			return [{ inserted: 1, checked: 1, conflicts: 0 }]
		}
		throw new Error('Unexpected synthetic SQL statement')
	},
	batch(text: string): void {
		this.statements.push({ text, inputs: {} })
		if (text.startsWith('CREATE TABLE #fg_import_expected')) this.log.push('ddl:stage-table')
		else if (text.startsWith('CREATE TABLE [dbo].[ts_dept]')) this.log.push('ddl:ts_dept')
		else if (text.startsWith('SET ')) this.log.push('ddl:set')
		else throw new Error('Unexpected synthetic SQL batch')
	}
}

jest.mock('mssql', () => {
	class Request {
		private readonly inputs: MockRequestInputs = {}
		input(name: string, _type: unknown, value: unknown) {
			this.inputs[name] = value
			return this
		}
		async query(text: string) {
			mockState.recordsets = undefined
			const recordset = mockState.query(text, this.inputs)
			return { recordset, recordsets: mockState.recordsets ?? [recordset] }
		}
		async batch(text: string) {
			mockState.batch(text)
			return { recordset: [] }
		}
	}
	class Transaction {
		async begin() {
			mockState.log.push('begin')
		}
		async commit() {
			mockState.log.push('commit')
		}
		async rollback() {
			mockState.log.push('rollback')
		}
	}
	class ConnectionPool {
		connected = false
		async connect() {
			mockState.log.push('connect')
			this.connected = true
			return this
		}
		request() {
			return new Request()
		}
		async close() {
			this.connected = false
			mockState.log.push('close')
		}
	}
	const sql = {
		Request,
		Transaction,
		ConnectionPool,
		NVarChar: (length: number) => ({ length }),
		MAX: -1,
		ISOLATION_LEVEL: { SERIALIZABLE: 4 }
	}
	return { __esModule: true, default: sql, ...sql }
})

jest.mock('./test-environment', () => ({ assertRunnerWriteTarget: jest.fn() }))

const attestation = {
	version: 2,
	project: 'finished-goods-test-123',
	gatewayId: `aaaaaaaaaaaa${'0'.repeat(52)}`,
	runnerId: 'b'.repeat(64),
	hostname: 'aaaaaaaaaaaa',
	issuedAt: '2026-12-09T08:00:00.000Z',
	expiresAt: '2026-12-09T08:15:00.000Z',
	signature: `${'A'.repeat(86)}==`
}
const guard = jest.mocked(assertRunnerWriteTarget)
const table = { database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }
const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]

async function connectFinishedGoods() {
	const { connectTestSql } = await import('./sql-jsonl-mssql')
	mockState.database = 'finished_goods_test'
	const connection = await connectTestSql('finished_goods_test')
	mockState.log = []
	return connection
}

function expectGuardBeforeEachWrite(writes: string[]) {
	for (const write of writes) {
		const index = mockState.log.indexOf(write)
		expect(index).toBeGreaterThan(0)
		expect(mockState.log[index - 1]).toBe('guard')
	}
}

describe('guarded SQL test writes (synthetic driver, no database)', () => {
	beforeAll(() => assertIsolatedRuntime())

	const readFileSync = fs.readFileSync
	let secret: string | undefined
	beforeEach(() => {
		secret = 'synthetic-unused\n'
		jest.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, options?: never) => {
			if (file !== '/run/secrets/finished_goods_test_sa_password') return readFileSync(file, options)
			mockState.log.push('read-secret')
			if (secret === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
			return secret
		}) as typeof fs.readFileSync)
		mockState.log = []
		mockState.statements = []
		mockState.machineName = attestation.hostname
		mockState.database = 'master'
		mockState.databasePresent = false
		mockState.tablePresent = false
		guard.mockReset()
		guard.mockImplementation(() => {
			mockState.log.push('guard')
			return attestation as ReturnType<typeof assertRunnerWriteTarget>
		})
	})

	it.each(['run-isolated-sql-import', 'sql-jsonl-mssql'] as const)(
		'rejects a caller-supplied connector via %s before connecting or creating a database',
		async (module) => {
			const { ensureTestSqlDatabase } = await import(`./${module}`)
			const connect = jest.fn(async () => ({
				query: async () => {
					mockState.log.push('create-database:fake')
					return [{ database: 'master', machineName: attestation.hostname }]
				},
				close: async () => undefined
			}))
			await expect(
				(ensureTestSqlDatabase as (database: string, connect: unknown) => Promise<unknown>)(
					'syscloud_vn_test',
					connect
				)
			).rejects.toThrow('Caller-supplied SQL connector is not accepted')
			expect(connect).not.toHaveBeenCalled()
			expect(mockState.log).toEqual([])
		}
	)

	afterEach(() => jest.restoreAllMocks())

	it.each([
		['connectTestSql', (module: typeof import('./sql-jsonl-mssql')) => module.connectTestSql('finished_goods_test')],
		[
			'ensureTestSqlDatabase',
			(module: typeof import('./sql-jsonl-mssql')) => module.ensureTestSqlDatabase('syscloud_vn_test')
		]
	])('fails closed in %s when the SQL password secret file is missing, before connecting', async (_name, run) => {
		secret = undefined
		const module = await import('./sql-jsonl-mssql')
		await expect(run(module)).rejects.toThrow(
			'Isolated SQL test password secret is missing at /run/secrets/finished_goods_test_sa_password'
		)
		expect(mockState.log.filter((entry) => entry !== 'guard')).toEqual(['read-secret'])
	})

	it('rejects an empty SQL password secret before connecting', async () => {
		secret = '\n'
		const { connectTestSql } = await import('./sql-jsonl-mssql')
		await expect(connectTestSql('finished_goods_test')).rejects.toThrow(
			'Isolated SQL test password secret is invalid'
		)
		expect(mockState.log).not.toContain('connect')
	})

	it.each(['master', 'syscloud_vn', 'other_test', 'syscloud_vn_test]; SELECT 1; --', 'SYSCLOUD_VN_TEST'])(
		'rejects database name %s before the connector is called',
		async (database) => {
			const { ensureTestSqlDatabase } = await import('./sql-jsonl-mssql')
			await expect(ensureTestSqlDatabase(database)).rejects.toThrow('Unapproved SQL test database')
			expect(mockState.log).toEqual([])
			expect(guard).not.toHaveBeenCalled()
		}
	)

	it('creates only a missing syscloud_vn_test after the fixed guard, with a quoted parameter', async () => {
		const { ensureTestSqlDatabase } = await import('./sql-jsonl-mssql')
		await expect(ensureTestSqlDatabase('syscloud_vn_test')).resolves.toBe('created')
		expect(mockState.log).toEqual([
			'guard',
			'read-secret',
			'connect',
			'identity',
			'guard',
			'probe-database',
			'guard',
			'create-database:syscloud_vn_test',
			'probe-database',
			'close'
		])
		const create = mockState.statements.find(({ text }) => text.includes('CREATE DATABASE'))
		expect(create?.text).toContain('QUOTENAME(@name)')
		expect(create?.text).not.toContain('syscloud_vn_test')
	})

	it('does not create a database that is already present', async () => {
		const { ensureTestSqlDatabase } = await import('./sql-jsonl-mssql')
		mockState.databasePresent = true
		await expect(ensureTestSqlDatabase('syscloud_vn_test')).resolves.toBe('present')
		expect(mockState.log.some((entry) => entry.startsWith('create-database'))).toBe(false)
		expect(mockState.log.at(-1)).toBe('close')
	})

	it.each(['finished_goods_test', 'wuerp_vnrd_test'])(
		'does not create the missing pre-provisioned database %s',
		async (database) => {
			const { ensureTestSqlDatabase } = await import('./sql-jsonl-mssql')
			await expect(ensureTestSqlDatabase(database)).rejects.toThrow('SQL database creation is not approved')
			expect(mockState.log.some((entry) => entry.startsWith('create-database'))).toBe(false)
			expect(mockState.log.at(-1)).toBe('close')
		}
	)

	it('does not create a database when the guard fails immediately before the write', async () => {
		const { ensureTestSqlDatabase } = await import('./sql-jsonl-mssql')
		guard.mockImplementation(() => {
			mockState.log.push('guard')
			if (mockState.log.includes('probe-database')) throw new Error('Host guard attestation is expired')
			return attestation as ReturnType<typeof assertRunnerWriteTarget>
		})
		await expect(ensureTestSqlDatabase('syscloud_vn_test')).rejects.toThrow('Host guard attestation is expired')
		expect(mockState.log.some((entry) => entry.startsWith('create-database'))).toBe(false)
		expect(mockState.log.at(-1)).toBe('close')
	})

	it('does not create a database on an endpoint whose machine name differs from the attestation', async () => {
		const { ensureTestSqlDatabase } = await import('./sql-jsonl-mssql')
		mockState.machineName = 'bbbbbbbbbbbb'
		await expect(ensureTestSqlDatabase('syscloud_vn_test')).rejects.toThrow('Unexpected SQL test endpoint identity')
		expect(mockState.log).not.toContain('probe-database')
		expect(mockState.log.at(-1)).toBe('close')
	})

	it('returns an opaque connection handle that exposes no raw request or query API', async () => {
		const connection = await connectFinishedGoods()
		const exposed = connection as unknown as Record<string, unknown>
		for (const member of ['request', 'query', 'batch', 'pool', 'transaction']) expect(exposed[member]).toBeUndefined()
		expect(Object.keys(connection)).toEqual([])
		expect(connection.connected).toBe(true)
		await connection.close()
		expect(connection.connected).toBe(false)
	})

	it('rejects a raw ConnectionPool or forged handle before any SQL is sent', async () => {
		const { MssqlStagedImportTransaction, MssqlImportTransaction, loadTestSqlMetadata, applyReviewedTableSchema } =
			await import('./sql-jsonl-mssql')
		const { ConnectionPool } = await import('mssql')
		const raw = new ConnectionPool({} as never) as never
		const forged = { connected: true, close: async () => undefined } as never
		for (const handle of [raw, forged]) {
			expect(() => new MssqlStagedImportTransaction(handle, table, columns)).toThrow(
				'Unverified SQL test connection'
			)
			expect(() => new MssqlImportTransaction(handle, table, columns)).toThrow('Unverified SQL test connection')
			await expect(loadTestSqlMetadata(handle, table)).rejects.toThrow('Unverified SQL test connection')
			await expect(
				applyReviewedTableSchema(handle, { database: 'syscloud_vn', table: 'ts_dept', count: 0 }, '')
			).rejects.toThrow('Unverified SQL test connection')
		}
		expect(mockState.log).toEqual([])
	})

	it('refuses a write when the attested hostname changes after the connection was verified', async () => {
		const { MssqlStagedImportTransaction } = await import('./sql-jsonl-mssql')
		const connection = await connectFinishedGoods()
		guard.mockImplementation(() => {
			mockState.log.push('guard')
			return { ...attestation, hostname: 'cccccccccccc' } as ReturnType<typeof assertRunnerWriteTarget>
		})
		const transaction = new MssqlStagedImportTransaction(connection, table, columns)
		await expect(transaction.begin()).rejects.toThrow('SQL identity does not match the host guard attestation')
		expect(mockState.log).not.toContain('begin')
	})

	it('counts synthetic keys through a guarded read that is always rolled back', async () => {
		const { countTestSqlRowsByKey } = await import('./sql-jsonl-mssql')
		const connection = await connectFinishedGoods()
		await expect(countTestSqlRowsByKey(connection, table, [-2147483648])).resolves.toBe(0)
		expect(mockState.log).toEqual(['guard', 'begin', 'identity', 'guard', 'count', 'guard', 'rollback'])
		const count = mockState.statements.find(({ text }) => text.includes('COUNT_BIG(*)'))
		expect(count?.inputs.keys).toBe('[-2147483648]')
		expect(count?.text).toContain('[dbo].[dv_rfidreader]')
	})

	it('evaluates an import statement only against a synthetic table variable and always rolls back', async () => {
		const { evaluateImportStatementOnSyntheticTarget } = await import('./sql-jsonl-mssql')
		const connection = await connectFinishedGoods()
		const synthetic = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: false }]
		await expect(
			evaluateImportStatementOnSyntheticTarget(connection, table, synthetic, 'staged', [{ id: 2 }], [{ id: 1 }])
		).resolves.toEqual({ result: [{ inserted: 1, checked: 1, conflicts: 0 }], target: [{ id: 1 }] })
		expect(mockState.log).toEqual(['guard', 'begin', 'identity', 'guard', 'synthetic-target', 'guard', 'rollback'])
		expect(mockState.log).not.toContain('commit')
		const statement = mockState.statements.find(({ text }) => text.includes('DECLARE @target'))
		expect(statement?.text).not.toContain('[dbo].[dv_rfidreader]')
		expect(statement?.inputs).toEqual({ rows: '[{"id":1}]', existing: '[{"id":2}]' })
	})

	it('guards every staged DDL, insert and commit immediately before the write', async () => {
		const { MssqlStagedImportTransaction } = await import('./sql-jsonl-mssql')
		const transaction = new MssqlStagedImportTransaction(await connectFinishedGoods(), table, columns)
		await transaction.begin()
		await transaction.stage([{ id: 1 }])
		await expect(transaction.finish()).resolves.toEqual({ inserted: 1, checked: 1, conflicts: 0 })
		await transaction.commit()
		expectGuardBeforeEachWrite(['begin', 'ddl:stage-table', 'insert:stage', 'insert:destination', 'commit'])
	})

	it('does not send a staged insert or rollback when the guard fails; closing the pool aborts instead', async () => {
		const { MssqlStagedImportTransaction } = await import('./sql-jsonl-mssql')
		const transaction = new MssqlStagedImportTransaction(await connectFinishedGoods(), table, columns)
		await transaction.begin()
		guard.mockImplementation(() => {
			mockState.log.push('guard')
			throw new Error('Runner is not in the attested gateway network namespace')
		})
		await expect(transaction.stage([{ id: 1 }])).rejects.toThrow('attested gateway network namespace')
		await expect(transaction.rollback()).rejects.toThrow('attested gateway network namespace')
		expect(mockState.log).not.toContain('insert:stage')
		expect(mockState.log).not.toContain('rollback')
		expect(mockState.log.at(-1)).toBe('close')
	})

	it('guards a rollback immediately before sending it', async () => {
		const { MssqlStagedImportTransaction } = await import('./sql-jsonl-mssql')
		const transaction = new MssqlStagedImportTransaction(await connectFinishedGoods(), table, columns)
		await transaction.begin()
		await transaction.rollback()
		expectGuardBeforeEachWrite(['rollback'])
	})

	it('guards each reviewed schema DDL batch and the commit', async () => {
		const { applyReviewedTableSchema } = await import('./sql-jsonl-mssql')
		const { connectTestSql } = await import('./sql-jsonl-mssql')
		mockState.database = 'syscloud_vn_test'
		const connection = await connectTestSql('syscloud_vn_test')
		mockState.log = []
		const script = await readFile(
			path.join(process.cwd(), 'src', 'databases', 'migrations', 'sql', 'ts_dept.sql'),
			'utf8'
		)
		await expect(
			applyReviewedTableSchema(connection, { database: 'syscloud_vn', table: 'ts_dept', count: 0 }, script)
		).resolves.toBe('created')
		expect(mockState.log.filter((entry) => entry.startsWith('ddl:'))).toEqual(['ddl:set', 'ddl:set', 'ddl:ts_dept'])
		expectGuardBeforeEachWrite(['ddl:ts_dept', 'commit'])
		for (const [index, entry] of mockState.log.entries())
			if (entry.startsWith('ddl:')) expect(mockState.log[index - 1]).toBe('guard')
	})

	it('does not recreate an existing reviewed table', async () => {
		const { applyReviewedTableSchema } = await import('./sql-jsonl-mssql')
		const { connectTestSql } = await import('./sql-jsonl-mssql')
		mockState.database = 'syscloud_vn_test'
		const connection = await connectTestSql('syscloud_vn_test')
		mockState.log = []
		mockState.tablePresent = true
		const script = await readFile(
			path.join(process.cwd(), 'src', 'databases', 'migrations', 'sql', 'ts_dept.sql'),
			'utf8'
		)
		await expect(
			applyReviewedTableSchema(connection, { database: 'syscloud_vn', table: 'ts_dept', count: 0 }, script)
		).resolves.toBe('present')
		expect(mockState.log.some((entry) => entry.startsWith('ddl:'))).toBe(false)
		expect(mockState.log).not.toContain('commit')
	})
})
