import { assertIsolatedRuntime } from './isolated-runtime'
import {
	buildStagedStatements,
	importKey,
	importStagedTableRows,
	inspectExport,
	readJsonl,
	selectImportColumns,
	validateImportRows,
	type ExportTable,
	type SqlColumn,
	type StagedImportTransaction
} from './sql-jsonl-import'
import {
	connectTestSql,
	loadTestSqlMetadata,
	MssqlStagedImportTransaction,
	testSqlDestination,
	type TestSqlConnection,
	type TestSqlDatabase
} from './sql-jsonl-mssql'
import { assertRunnerWriteTarget } from './test-environment'

type DestinationMetadata = Awaited<ReturnType<typeof loadTestSqlMetadata>>
type ReadDestination = (database: TestSqlDatabase, table: ExportTable) => Promise<DestinationMetadata>
type PreparedTable = {
	source: Awaited<ReturnType<typeof inspectExport>>[number]
	database: TestSqlDatabase
	columns: SqlColumn[]
	leadingKeyIndex: boolean
}

type InspectedTable = Awaited<ReturnType<typeof inspectExport>>[number]
type TableImportResult = { inserted: number; checked: number; conflicts: number }
type ImportDependencies = {
	inspectExport(directory: string): Promise<InspectedTable[]>
	prepare(source: InspectedTable): Promise<{ status: 'ready' | 'unavailable' }>
	checkCapacity(source: InspectedTable): Promise<void>
	importTable(source: InspectedTable, mode: 'import' | 'verify'): Promise<TableImportResult>
}
type MssqlAdapterServices = {
	inspectExport: typeof inspectExport
	connect: typeof connectTestSql
	metadata: typeof loadTestSqlMetadata
	checkCapacity(source: InspectedTable): Promise<void>
	makeTransaction(connection: TestSqlConnection, table: ExportTable, columns: SqlColumn[]): StagedImportTransaction
}

export type SqlImportReport = {
	tables: (TableImportResult & { database: TestSqlDatabase; table: string; read: number })[]
	blocked: { database: TestSqlDatabase; table: string }[]
}

type SqlCapacityTarget = {
	database: string
	table: string
	containerId: string
	sourceHash: string
	schemaHash: string
	rowCount: number
}
type SqlCapacityEvidence = SqlCapacityTarget & {
	measuredRows: number
	rollbackCompleted: boolean
	insertedRowsRemaining: number
	targetLogAvailableBytes: number
	tempdbLogAvailableBytes: number
	diskAvailableBytes: number
	targetLogRequiredBytes: number
	tempdbLogRequiredBytes: number
	diskRequiredBytes: number
}

export function assertSqlRollbackCapacity(expected: SqlCapacityTarget, observed: SqlCapacityEvidence): void {
	if (
		!['finished_goods_test', 'wuerp_vnrd_test', 'syscloud_vn_test'].includes(expected.database) ||
		!/^[A-Za-z_][A-Za-z0-9_]*$/.test(expected.table) ||
		!/^[a-f0-9]{64}$/.test(expected.containerId) ||
		!/^[a-f0-9]{64}$/.test(expected.sourceHash) ||
		!/^[a-f0-9]{64}$/.test(expected.schemaHash) ||
		!Number.isSafeInteger(expected.rowCount) ||
		expected.rowCount < 1 ||
		observed.database !== expected.database ||
		observed.table !== expected.table ||
		observed.containerId !== expected.containerId ||
		observed.sourceHash !== expected.sourceHash ||
		observed.schemaHash !== expected.schemaHash ||
		observed.rowCount !== expected.rowCount
	)
		throw new Error('SQL rollback capacity evidence does not match')
	const available = [observed.targetLogAvailableBytes, observed.tempdbLogAvailableBytes, observed.diskAvailableBytes]
	const required = [observed.targetLogRequiredBytes, observed.tempdbLogRequiredBytes, observed.diskRequiredBytes]
	if (
		observed.measuredRows !== expected.rowCount ||
		observed.rollbackCompleted !== true ||
		observed.insertedRowsRemaining !== 0 ||
		available.some((value) => !Number.isSafeInteger(value) || value < 0) ||
		required.some((value) => !Number.isSafeInteger(value) || value < 1)
	)
		throw new Error('Incomplete SQL rollback capacity evidence')
	if (available.some((value, index) => value < required[index])) throw new Error('Insufficient SQL rollback capacity')
}

export { buildReviewedTableSchemaBatches, ensureTestSqlDatabase } from './sql-jsonl-mssql'

export async function runSqlImport(directory: string): Promise<SqlImportReport> {
	assertIsolatedRuntime()
	assertRunnerWriteTarget()
	return runSqlImportWithDependencies(
		directory,
		createMssqlImportDependencies({
			inspectExport,
			connect: connectTestSql,
			metadata: loadTestSqlMetadata,
			checkCapacity: async () => {
				throw new Error('SQL rollback capacity is not verified')
			},
			makeTransaction: (connection, table, columns) => new MssqlStagedImportTransaction(connection, table, columns)
		})
	)
}

export function executePreparedSqlTable(
	source: InspectedTable,
	columns: SqlColumn[],
	transaction: StagedImportTransaction,
	previous?: TableImportResult
): Promise<TableImportResult> {
	return importStagedTableRows(
		source,
		columns,
		readJsonl(source.file, source.hash),
		transaction,
		500,
		previous ? { expectedInserted: 0, expectedConflicts: previous.conflicts } : undefined
	)
}

export function createMssqlImportDependencies(services: MssqlAdapterServices): ImportDependencies {
	const prepared = new Map<string, { source: InspectedTable; columns: SqlColumn[]; database: TestSqlDatabase }>()
	const results = new Map<string, TableImportResult>()
	const tableKey = (source: InspectedTable): string => `${source.database}.${source.table}`
	return {
		inspectExport: services.inspectExport,
		async prepare(source) {
			const database = testSqlDestination(source)
			const connection = await services.connect(database)
			let metadata: DestinationMetadata
			try {
				metadata = await services.metadata(connection, source)
			} finally {
				await connection.close()
			}
			const key = importKey(source)
			const columns = source.count
				? selectImportColumns(source.columns, metadata.columns)
				: metadata.columns.filter((column) => column.name === key && !column.computed)
			buildStagedStatements(source, columns)
			for await (const row of readJsonl(source.file, source.hash)) validateImportRows(columns, [row])
			prepared.set(tableKey(source), { source, columns, database })
			return { status: 'ready' }
		},
		checkCapacity: services.checkCapacity,
		async importTable(source, mode) {
			const entry = prepared.get(tableKey(source))
			if (entry?.source !== source) throw new Error('SQL table was not preflighted')
			const previous = results.get(tableKey(source))
			if ((mode === 'verify' && !previous) || (mode === 'import' && previous))
				throw new Error('Invalid SQL import sequence')
			const connection = await services.connect(entry.database)
			let result: TableImportResult
			try {
				const transaction = services.makeTransaction(connection, source, entry.columns)
				result = await executePreparedSqlTable(source, entry.columns, transaction, previous)
			} catch (error) {
				try {
					await connection.close()
				} catch (closeError) {
					throw new AggregateError([error, closeError], 'SQL import and connection cleanup failed', {
						cause: closeError
					})
				}
				throw error
			}
			await connection.close()
			if (mode === 'import') results.set(tableKey(source), result)
			return result
		}
	}
}

export async function runSqlImportWithDependencies(
	directory: string,
	dependencies: ImportDependencies
): Promise<SqlImportReport> {
	const sources = await dependencies.inspectExport(directory)
	const ready: InspectedTable[] = []
	const report: SqlImportReport = { tables: [], blocked: [] }
	for (const source of sources) {
		const database = testSqlDestination(source)
		const preparation = await dependencies.prepare(source)
		if (preparation.status === 'unavailable') {
			report.blocked.push({ database, table: source.table })
		} else if (preparation.status === 'ready') {
			ready.push(source)
		} else {
			throw new Error('Invalid SQL destination preflight result')
		}
	}
	ready.sort((left, right) => left.count - right.count)
	for (const source of ready) {
		await dependencies.checkCapacity(source)
		const initial = await dependencies.importTable(source, 'import')
		if (
			initial.checked !== source.count ||
			!Number.isSafeInteger(initial.inserted) ||
			initial.inserted < 0 ||
			!Number.isSafeInteger(initial.conflicts) ||
			initial.conflicts < 0 ||
			initial.inserted + initial.conflicts > source.count
		)
			throw new Error('Initial import verification failed')
		const repeated = await dependencies.importTable(source, 'verify')
		if (repeated.checked !== source.count || repeated.inserted !== 0 || repeated.conflicts !== initial.conflicts)
			throw new Error('Idempotency verification failed')
		report.tables.push({
			database: testSqlDestination(source),
			table: source.table,
			read: source.count,
			...initial
		})
	}
	return report
}

export async function preflightSqlImport(
	directory: string,
	readDestination: ReadDestination
): Promise<PreparedTable[]> {
	const sources = await inspectExport(directory)
	const prepared: PreparedTable[] = []
	const errors: Error[] = []
	for (const source of sources) {
		const database = testSqlDestination(source)
		try {
			const metadata = await readDestination(database, source)
			const key = importKey(source)
			const columns = source.count
				? selectImportColumns(source.columns, metadata.columns)
				: metadata.columns.filter((column) => column.name === key && !column.computed)
			buildStagedStatements(source, columns)
			const leadingKeyIndex = metadata.indexes.some(
				(index) => !index.disabled && !index.filtered && index.keyOrdinal === 1 && index.column === key
			)
			prepared.push({ source, database, columns, leadingKeyIndex })
		} catch (error) {
			errors.push(new Error(`SQL destination preflight failed: ${database}.dbo.${source.table}`, { cause: error }))
		}
	}
	if (errors.length) throw new AggregateError(errors, 'SQL destination preflight failed; no tables were imported')
	for (const { source, database, columns } of prepared) {
		try {
			for await (const row of readJsonl(source.file, source.hash)) validateImportRows(columns, [row])
		} catch (error) {
			throw new Error(`SQL source compatibility preflight failed: ${database}.dbo.${source.table}`, { cause: error })
		}
	}
	return prepared
}

export function inspectIsolatedSqlImport(directory: string): Promise<PreparedTable[]> {
	return preflightSqlImport(directory, async (database, table) => {
		const connection = await connectTestSql(database)
		try {
			return await loadTestSqlMetadata(connection, table)
		} finally {
			await connection.close()
		}
	})
}
