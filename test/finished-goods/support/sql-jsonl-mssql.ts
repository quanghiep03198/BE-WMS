import sql from 'mssql'
import { createHash } from 'node:crypto'
import fs from 'node:fs'

import {
	assertIsolatedRuntime,
	assertIsolatedSqlImportIdentity,
	assertIsolatedSqlImportTarget
} from './isolated-runtime'
import {
	buildBatchStatement,
	buildStagedStatements,
	importKey,
	validateImportRows,
	validateTable,
	type ExportTable,
	type ImportTransaction,
	type SqlColumn,
	type SqlDestinationColumn,
	type StagedImportResult
} from './sql-jsonl-import'
import { assertRunnerWriteTarget, type HostGuardAttestation } from './test-environment'

export type TestSqlDatabase = 'finished_goods_test' | 'wuerp_vnrd_test' | 'syscloud_vn_test'

const IDENTITY_QUERY =
	"SELECT DB_NAME() AS [database], CONVERT(nvarchar(128), SERVERPROPERTY('MachineName')) AS machineName"
const DESTINATIONS: Record<string, TestSqlDatabase> = {
	DV_DATA_LAKE: 'finished_goods_test',
	wuerp_vnrd: 'wuerp_vnrd_test',
	syscloud_vn: 'syscloud_vn_test'
}
const APPROVED_TEST_DATABASES: readonly string[] = ['finished_goods_test', 'wuerp_vnrd_test', 'syscloud_vn_test']
const CREATABLE_TEST_DATABASES: readonly string[] = ['syscloud_vn_test']
const DATABASE_PROBE = 'SELECT CAST(CASE WHEN DB_ID(@name) IS NULL THEN 0 ELSE 1 END AS bit) AS present'
const CREATE_DATABASE = `IF DB_ID(@name) IS NOT NULL
	THROW 50010, 'SQL test database already exists', 1;
DECLARE @statement nvarchar(max) = N'CREATE DATABASE ' + QUOTENAME(@name);
EXEC sys.sp_executesql @statement;`
const TABLE_PROBE = "SELECT CAST(CASE WHEN OBJECT_ID(@name, N'U') IS NULL THEN 0 ELSE 1 END AS bit) AS present"

type SqlEndpointIdentity = { database: string; machineName: string }

export function testSqlDestination(table: ExportTable): TestSqlDatabase {
	validateTable(table)
	return DESTINATIONS[table.database]
}

export type SqlIndexColumn = {
	name: string
	column: string
	primary: boolean
	unique: boolean
	disabled: boolean
	filtered: boolean
	keyOrdinal: number
	included: boolean
}

/**
 * Fixed write guard: callers cannot replace it. It re-reads the host-issued attestation inside the
 * runner before every SQL write and binds the endpoint and database to what the runner observes:
 * the attested gateway hostname pinned when the connection was verified and SQL MachineName.
 */
function guardSqlWrite(
	database: TestSqlDatabase | 'master',
	pinnedHostname?: string,
	observed?: SqlEndpointIdentity
): HostGuardAttestation {
	const attestation = assertRunnerWriteTarget()
	if (database === 'master') assertIsolatedRuntime()
	else assertIsolatedSqlImportTarget({ host: '127.0.0.1', port: 1433, database })
	if (pinnedHostname !== undefined && pinnedHostname !== attestation.hostname)
		throw new Error('SQL identity does not match the host guard attestation')
	if (observed) {
		if (observed.database !== database || observed.machineName !== attestation.hostname)
			throw new Error('Unexpected SQL test endpoint identity')
		if (database !== 'master') assertIsolatedSqlImportIdentity(observed, database, attestation.hostname)
	}
	return attestation
}

function singleIdentity(rows: SqlEndpointIdentity[]): SqlEndpointIdentity {
	if (rows.length !== 1) throw new Error('Unexpected SQL test endpoint identity')
	return rows[0]
}

function assertDestination(database: TestSqlDatabase, table: ExportTable): void {
	assertIsolatedSqlImportTarget({ host: '127.0.0.1', port: 1433, database })
	if (testSqlDestination(table) !== database) throw new Error('Import table does not belong to the test database')
}

export const TEST_SQL_PASSWORD_SECRET = '/run/secrets/finished_goods_test_sa_password'

// Read from the read-only Docker secret on every connection; the value is never logged or returned.
function testSqlPassword(): string {
	let content: string
	try {
		content = fs.readFileSync(TEST_SQL_PASSWORD_SECRET, 'utf8')
	} catch {
		throw new Error(`Isolated SQL test password secret is missing at ${TEST_SQL_PASSWORD_SECRET}`)
	}
	const password = content.replace(/\r?\n$/, '')
	if (!password || password.length > 128 || /[\r\n]/.test(password))
		throw new Error(`Isolated SQL test password secret is invalid at ${TEST_SQL_PASSWORD_SECRET}`)
	return password
}

function testSqlPool(database: TestSqlDatabase | 'master'): sql.ConnectionPool {
	return new sql.ConnectionPool({
		server: '127.0.0.1',
		port: 1433,
		database,
		user: 'sa',
		password: testSqlPassword(),
		pool: { min: 0, max: 1 },
		requestTimeout: 120_000,
		options: { encrypt: true, trustServerCertificate: true }
	})
}

async function closeAfterFailure(pool: sql.ConnectionPool, error: unknown): Promise<never> {
	try {
		await pool.close()
	} catch (closeError) {
		throw new AggregateError([error, closeError], 'SQL test connection and cleanup failed', { cause: closeError })
	}
	throw error
}

type VerifiedConnection = { pool: sql.ConnectionPool; database: TestSqlDatabase; hostname: string }
const VERIFIED_CONNECTIONS = new WeakMap<object, VerifiedConnection>()
const CONNECTION_TOKEN = Symbol('verified SQL test connection')

/**
 * Opaque handle for a verified test SQL connection. It exposes no request/query API; only the
 * guarded functions and classes in this module can reach the underlying pool.
 */
export class TestSqlConnection {
	constructor(token: symbol) {
		if (token !== CONNECTION_TOKEN) throw new Error('Unverified SQL test connection')
	}

	get database(): TestSqlDatabase {
		return verifiedConnection(this).database
	}

	get connected(): boolean {
		return verifiedConnection(this).pool.connected
	}

	close(): Promise<void> {
		return verifiedConnection(this).pool.close()
	}
}

function verifiedConnection(connection: unknown): VerifiedConnection {
	const verified = connection && typeof connection === 'object' ? VERIFIED_CONNECTIONS.get(connection) : undefined
	if (!verified) throw new Error('Unverified SQL test connection')
	return verified
}

function assertApprovedDatabase(database: string): asserts database is TestSqlDatabase {
	if (!APPROVED_TEST_DATABASES.includes(database)) throw new Error('Unapproved SQL test database')
}

export async function connectTestSql(database: TestSqlDatabase): Promise<TestSqlConnection> {
	assertApprovedDatabase(database)
	const { hostname } = guardSqlWrite(database)
	const pool = testSqlPool(database)
	try {
		await pool.connect()
		const result = await pool.request().query<SqlEndpointIdentity>(IDENTITY_QUERY)
		guardSqlWrite(database, hostname, singleIdentity(result.recordset))
	} catch (error) {
		return closeAfterFailure(pool, error)
	}
	const connection = new TestSqlConnection(CONNECTION_TOKEN)
	VERIFIED_CONNECTIONS.set(connection, { pool, database, hostname })
	return connection
}

type SqlAdminSession = {
	hostname: string
	query<T>(statement: string, name: string): Promise<T[]>
	close(): Promise<void>
}

async function connectTestSqlAdmin(): Promise<SqlAdminSession> {
	const { hostname } = guardSqlWrite('master')
	const pool = testSqlPool('master')
	try {
		await pool.connect()
	} catch (error) {
		return closeAfterFailure(pool, error)
	}
	return {
		hostname,
		async query<T>(statement: string, name: string): Promise<T[]> {
			const result = await pool.request().input('name', sql.NVarChar(128), name).query<T>(statement)
			return result.recordset
		},
		close: () => pool.close()
	}
}

async function probeDatabase(session: SqlAdminSession, database: string): Promise<boolean> {
	const rows = await session.query<{ present: unknown }>(DATABASE_PROBE, database)
	if (rows.length !== 1 || typeof rows[0].present !== 'boolean')
		throw new Error('SQL database existence is not verified')
	return rows[0].present
}

/** Always uses the module's own guarded admin connection; no connector or guard can be supplied. */
export async function ensureTestSqlDatabase(
	database: string,
	...unexpected: unknown[]
): Promise<'present' | 'created'> {
	if (unexpected.length) throw new Error('Caller-supplied SQL connector is not accepted')
	if (typeof database !== 'string') throw new Error('Unapproved SQL test database')
	assertApprovedDatabase(database)
	const session = await connectTestSqlAdmin()
	try {
		guardSqlWrite(
			'master',
			session.hostname,
			singleIdentity(await session.query<SqlEndpointIdentity>(IDENTITY_QUERY, database))
		)
		if (await probeDatabase(session, database)) return 'present'
		if (!CREATABLE_TEST_DATABASES.includes(database)) throw new Error('SQL database creation is not approved')
		guardSqlWrite('master', session.hostname)
		await session.query(CREATE_DATABASE, database)
		if (!(await probeDatabase(session, database))) throw new Error('SQL database creation is not verified')
		return 'created'
	} finally {
		await session.close()
	}
}

export function buildReviewedTableSchemaBatches(table: ExportTable, script: string): string[] {
	const hash = createHash('sha256').update(script, 'utf8').digest('hex')
	if (
		table.database !== 'syscloud_vn' ||
		table.table !== 'ts_dept' ||
		hash !== 'c64372cbd30c97743803d451b7e84bd0009b0b6747ef8d91ea19346d01f2a7c6'
	)
		throw new Error('Unapproved SQL schema statement')
	const withoutDirective = script.replace(/^USE syscloud_vn;\s*/i, '')
	if (withoutDirective === script) throw new Error('Unapproved SQL schema statement')
	const batches = withoutDirective
		.split(/^\s*GO\s*$/gim)
		.map((batch) => batch.trim())
		.filter(Boolean)
	if (
		batches.length !== 3 ||
		batches[0] !== 'SET ANSI_NULLS ON;' ||
		batches[1] !== 'SET QUOTED_IDENTIFIER ON;' ||
		!batches[2].startsWith('CREATE TABLE [dbo].[ts_dept] (')
	)
		throw new Error('Unapproved SQL schema statement')
	return batches
}

async function guardedRollback(
	transaction: sql.Transaction,
	database: TestSqlDatabase,
	hostname: string
): Promise<void> {
	guardSqlWrite(database, hostname)
	await transaction.rollback()
}

function connectionFor(connection: TestSqlConnection, table: ExportTable): VerifiedConnection {
	const verified = verifiedConnection(connection)
	assertDestination(verified.database, table)
	return verified
}

export async function applyReviewedTableSchema(
	connection: TestSqlConnection,
	table: ExportTable,
	script: string
): Promise<'present' | 'created'> {
	const { pool, database, hostname } = verifiedConnection(connection)
	const batches = buildReviewedTableSchemaBatches(table, script)
	assertDestination(database, table)
	guardSqlWrite(database, hostname)
	const transaction = new sql.Transaction(pool)
	await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE)
	try {
		const observed = await new sql.Request(transaction).query<SqlEndpointIdentity>(IDENTITY_QUERY)
		guardSqlWrite(database, hostname, singleIdentity(observed.recordset))
		const probe = await new sql.Request(transaction)
			.input('name', sql.NVarChar(256), `dbo.${table.table}`)
			.query<{ present: unknown }>(TABLE_PROBE)
		if (probe.recordset.length !== 1 || typeof probe.recordset[0].present !== 'boolean')
			throw new Error('SQL table existence is not verified')
		if (probe.recordset[0].present) {
			await guardedRollback(transaction, database, hostname)
			return 'present'
		}
		for (const batch of batches) {
			guardSqlWrite(database, hostname)
			await new sql.Request(transaction).batch(batch)
		}
		guardSqlWrite(database, hostname)
	} catch (error) {
		try {
			await guardedRollback(transaction, database, hostname)
		} catch (rollbackError) {
			throw new AggregateError([error, rollbackError], 'SQL schema change and rollback failed', {
				cause: rollbackError
			})
		}
		throw error
	}
	await transaction.commit()
	return 'created'
}

export async function loadTestSqlMetadata(
	connection: TestSqlConnection,
	table: ExportTable
): Promise<{ columns: SqlDestinationColumn[]; indexes: SqlIndexColumn[] }> {
	const { pool, database, hostname } = connectionFor(connection, table)
	guardSqlWrite(database, hostname)
	const transaction = new sql.Transaction(pool)
	await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE)
	let metadata: { columns: SqlDestinationColumn[]; indexes: SqlIndexColumn[] }
	try {
		const actual = await new sql.Request(transaction).query<SqlEndpointIdentity>(IDENTITY_QUERY)
		guardSqlWrite(database, hostname, singleIdentity(actual.recordset))
		const result = await new sql.Request(transaction).input('table', sql.NVarChar(128), table.table)
			.query<SqlDestinationColumn>(`
			SELECT c.name, t.name AS type, c.max_length AS maxLength, c.precision, c.scale,
				c.is_identity AS [identity], c.is_nullable AS nullable,
				CAST(CASE WHEN c.default_object_id <> 0 THEN 1 ELSE 0 END AS bit) AS hasDefault,
				c.is_computed AS computed
			FROM sys.tables AS tbl
			INNER JOIN sys.schemas AS s ON s.schema_id = tbl.schema_id
			INNER JOIN sys.columns AS c ON c.object_id = tbl.object_id
			INNER JOIN sys.types AS t ON t.user_type_id = c.user_type_id
			WHERE s.name = N'dbo' AND tbl.name = @table
			ORDER BY c.column_id
		`)
		if (!result.recordset.length) throw new Error('SQL destination table is missing')
		const indexes = await new sql.Request(transaction).input('table', sql.NVarChar(128), table.table)
			.query<SqlIndexColumn>(`
			SELECT i.name, c.name AS [column], i.is_primary_key AS [primary], i.is_unique AS [unique],
				i.is_disabled AS disabled, i.has_filter AS filtered, ic.key_ordinal AS keyOrdinal,
				ic.is_included_column AS included
			FROM sys.tables AS tbl
			INNER JOIN sys.schemas AS s ON s.schema_id = tbl.schema_id
			INNER JOIN sys.indexes AS i ON i.object_id = tbl.object_id
			INNER JOIN sys.index_columns AS ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
			INNER JOIN sys.columns AS c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
			WHERE s.name = N'dbo' AND tbl.name = @table AND i.index_id > 0 AND i.is_hypothetical = 0
			ORDER BY i.index_id, ic.index_column_id
		`)
		metadata = { columns: result.recordset, indexes: indexes.recordset }
	} catch (error) {
		try {
			await guardedRollback(transaction, database, hostname)
		} catch (rollbackError) {
			throw new AggregateError([error, rollbackError], 'SQL metadata check and rollback failed', {
				cause: rollbackError
			})
		}
		throw error
	}
	await guardedRollback(transaction, database, hostname)
	return metadata
}

export class MssqlStagedImportTransaction {
	private readonly transaction: sql.Transaction
	private readonly statements: ReturnType<typeof buildStagedStatements>
	private readonly pool: sql.ConnectionPool
	private readonly database: TestSqlDatabase
	private readonly hostname: string
	private staged = 0
	private finished = false
	private committed = false

	constructor(
		connection: TestSqlConnection,
		private readonly table: ExportTable,
		private readonly columns: SqlColumn[]
	) {
		const verified = connectionFor(connection, table)
		this.pool = verified.pool
		this.database = verified.database
		this.hostname = verified.hostname
		this.statements = buildStagedStatements(table, columns)
		this.transaction = new sql.Transaction(this.pool)
	}

	private guard(observed?: SqlEndpointIdentity): void {
		guardSqlWrite(this.database, this.hostname, observed)
	}

	/** A failed guard skips the rollback request; closing the pool aborts the open transaction instead. */
	private async rollbackAndClose(rollback: boolean): Promise<unknown[]> {
		const errors: unknown[] = []
		if (rollback) {
			try {
				await guardedRollback(this.transaction, this.database, this.hostname)
			} catch (rollbackError) {
				errors.push(rollbackError)
			}
		}
		try {
			await this.pool.close()
		} catch (closeError) {
			errors.push(closeError)
		}
		return errors
	}

	private async failAndClose(error: unknown, rollback: boolean): Promise<never> {
		const errors = [error, ...(await this.rollbackAndClose(rollback))]
		if (errors.length > 1) throw new AggregateError(errors, 'Staged import and cleanup failed')
		throw error
	}

	async begin(): Promise<void> {
		try {
			this.guard()
			await this.transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE)
		} catch (error) {
			return this.failAndClose(error, false)
		}
		try {
			const result = await new sql.Request(this.transaction).query<SqlEndpointIdentity>(IDENTITY_QUERY)
			this.guard(singleIdentity(result.recordset))
			await new sql.Request(this.transaction).batch(this.statements.create)
		} catch (error) {
			return this.failAndClose(error, true)
		}
	}

	async stage(rows: unknown[]): Promise<void> {
		if (this.finished || !rows.length || rows.length > 1000) throw new Error('Invalid staged import batch')
		validateImportRows(this.columns, rows)
		if (this.staged + rows.length > this.table.count) throw new Error('Import row count differs from export summary')
		this.guard()
		const result = await new sql.Request(this.transaction)
			.input('rows', sql.NVarChar(sql.MAX), JSON.stringify(rows))
			.query<{ staged: number }>(`${this.statements.stage}\nSELECT @@ROWCOUNT AS staged;`)
		if (result.recordset.length !== 1 || result.recordset[0].staged !== rows.length)
			throw new Error('Staged import batch verification failed')
		this.staged += rows.length
	}

	async finish(): Promise<StagedImportResult> {
		if (this.finished || this.staged !== this.table.count)
			throw new Error('Import row count differs from export summary')
		this.guard()
		const result = await new sql.Request(this.transaction).query<StagedImportResult>(this.statements.finish)
		const summary = result.recordset[0]
		if (result.recordset.length !== 1 || !summary) throw new Error('Staged import verification failed')
		const { inserted, checked, conflicts } = summary
		if (
			checked !== this.table.count ||
			!Number.isSafeInteger(inserted) ||
			!Number.isSafeInteger(conflicts) ||
			inserted < 0 ||
			conflicts < 0 ||
			inserted + conflicts > checked
		)
			throw new Error('Staged import verification failed')
		this.finished = true
		return { inserted, checked, conflicts }
	}

	async commit(): Promise<void> {
		try {
			if (!this.finished) throw new Error('Staged import is not verified')
			this.guard()
		} catch (error) {
			return this.failAndClose(error, true)
		}
		try {
			await this.transaction.commit()
		} catch (error) {
			return this.failAndClose(new Error('SQL commit outcome is unknown', { cause: error }), false)
		}
		this.committed = true
		try {
			await this.pool.close()
		} catch (error) {
			throw new Error('SQL import committed but connection cleanup failed', { cause: error })
		}
	}

	async rollback(): Promise<void> {
		if (this.committed) throw new Error('Cannot roll back a committed import')
		const errors = await this.rollbackAndClose(true)
		if (errors.length > 1) throw new AggregateError(errors, 'SQL rollback and connection cleanup failed')
		if (errors.length) throw errors[0]
	}
}

export class MssqlImportTransaction implements ImportTransaction {
	private readonly transaction: sql.Transaction
	private readonly statement: string
	private readonly database: TestSqlDatabase
	private readonly hostname: string

	constructor(connection: TestSqlConnection, table: ExportTable, columns: SqlColumn[]) {
		const verified = connectionFor(connection, table)
		this.database = verified.database
		this.hostname = verified.hostname
		this.statement = buildBatchStatement(table, columns)
		this.transaction = new sql.Transaction(verified.pool)
	}

	async begin(): Promise<void> {
		guardSqlWrite(this.database, this.hostname)
		await this.transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE)
		try {
			const result = await new sql.Request(this.transaction).query<SqlEndpointIdentity>(IDENTITY_QUERY)
			guardSqlWrite(this.database, this.hostname, singleIdentity(result.recordset))
		} catch (error) {
			try {
				await guardedRollback(this.transaction, this.database, this.hostname)
			} catch (rollbackError) {
				throw new AggregateError([error, rollbackError], 'SQL identity check and rollback failed', {
					cause: rollbackError
				})
			}
			throw error
		}
	}

	async execute(statement: string, rows: unknown[]): Promise<{ inserted: number; checked: number }> {
		if (statement !== this.statement) throw new Error('Unapproved SQL import statement')
		guardSqlWrite(this.database, this.hostname)
		const result = await new sql.Request(this.transaction)
			.input('rows', sql.NVarChar(sql.MAX), JSON.stringify(rows))
			.query<{ inserted: number; checked: number }>(statement)
		if (result.recordset.length !== 1) throw new Error('Invalid SQL import result')
		return result.recordset[0]
	}

	async commit(): Promise<void> {
		guardSqlWrite(this.database, this.hostname)
		await this.transaction.commit()
	}

	async rollback(): Promise<void> {
		await guardedRollback(this.transaction, this.database, this.hostname)
	}
}

/** Runs guarded read-only work in a SERIALIZABLE transaction that is always rolled back. */
async function withRolledBackTransaction<T>(
	connection: TestSqlConnection,
	table: ExportTable,
	work: (transaction: sql.Transaction) => Promise<T>
): Promise<T> {
	const { pool, database, hostname } = connectionFor(connection, table)
	guardSqlWrite(database, hostname)
	const transaction = new sql.Transaction(pool)
	await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE)
	let result: T
	try {
		const observed = await new sql.Request(transaction).query<SqlEndpointIdentity>(IDENTITY_QUERY)
		guardSqlWrite(database, hostname, singleIdentity(observed.recordset))
		result = await work(transaction)
	} catch (error) {
		try {
			await guardedRollback(transaction, database, hostname)
		} catch (rollbackError) {
			throw new AggregateError([error, rollbackError], 'SQL check and rollback failed', { cause: rollbackError })
		}
		throw error
	}
	await guardedRollback(transaction, database, hostname)
	return result
}

/** Counts destination rows by import key through the guarded connection; never writes. */
export async function countTestSqlRowsByKey(
	connection: TestSqlConnection,
	table: ExportTable,
	keys: number[]
): Promise<number> {
	if (!keys.length || keys.length > 1000 || keys.some((key) => !Number.isSafeInteger(key)))
		throw new Error('Invalid SQL key selection')
	const key = importKey(table)
	return withRolledBackTransaction(connection, table, async (transaction) => {
		const result = await new sql.Request(transaction)
			.input('keys', sql.NVarChar(sql.MAX), JSON.stringify(keys))
			.query<{ count: unknown }>(
				`SELECT COUNT_BIG(*) AS count FROM [dbo].[${table.table}] WHERE [${key}] IN (SELECT CAST([value] AS bigint) FROM OPENJSON(@keys));`
			)
		const count = Number(result.recordset[0]?.count)
		if (result.recordset.length !== 1 || !Number.isSafeInteger(count)) throw new Error('Invalid SQL row count')
		return count
	})
}

/**
 * Evaluates the production import statement against a synthetic table variable instead of the
 * destination table, inside a transaction that is always rolled back.
 */
export async function evaluateImportStatementOnSyntheticTarget(
	connection: TestSqlConnection,
	table: ExportTable,
	columns: SqlColumn[],
	mode: 'batch' | 'staged',
	existing: unknown[],
	rows: unknown[]
): Promise<{ result: Record<string, unknown>[]; target: Record<string, unknown>[] }> {
	const synthetic = columns.map((column) => ({ ...column, identity: false }))
	validateImportRows(synthetic, existing)
	validateImportRows(synthetic, rows)
	const destination = `[dbo].[${table.table}]`
	const staged = buildStagedStatements({ ...table, count: Math.max(table.count, 1) }, synthetic)
	const declare = staged.create.replace(/^CREATE TABLE #fg_import_expected /, 'DECLARE @target TABLE ')
	const fill = staged.stage
		.replace(/^INSERT INTO #fg_import_expected /, 'INSERT INTO @target ')
		.replace('@rows', '@existing')
	const evaluate =
		mode === 'batch' ? buildBatchStatement(table, synthetic) : [staged.create, staged.stage, staged.finish].join('\n')
	const statement = [
		declare,
		fill,
		evaluate.replaceAll(destination, '@target'),
		`SELECT ${synthetic.map(({ name }) => `[${name}]`).join(', ')} FROM @target ORDER BY [${importKey(table)}];`
	].join('\n')
	if (declare === staged.create || fill === staged.stage || statement.includes('[dbo].'))
		throw new Error('Unapproved synthetic SQL statement')
	return withRolledBackTransaction(connection, table, async (transaction) => {
		const response = await new sql.Request(transaction)
			.input('rows', sql.NVarChar(sql.MAX), JSON.stringify(rows))
			.input('existing', sql.NVarChar(sql.MAX), JSON.stringify(existing))
			.query(statement)
		const recordsets = response.recordsets as unknown as Record<string, unknown>[][]
		if (recordsets.length < 2) throw new Error('Invalid synthetic SQL result')
		return { result: recordsets[0], target: recordsets[recordsets.length - 1] }
	})
}
