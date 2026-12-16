import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'

export type ExportTable = { database: string; table: string; count: number }
export type SqlColumn = {
	name: string
	type: string
	maxLength: number
	precision: number
	scale: number
	identity: boolean
	nullable?: boolean
}

export type SqlDestinationColumn = SqlColumn & {
	nullable: boolean
	hasDefault: boolean
	computed: boolean
}

export function selectImportColumns(names: string[], metadata: SqlDestinationColumn[]): SqlColumn[] {
	if (!names.length || !metadata.length) throw new Error('Import column metadata is empty')
	if (new Set(names.map((name) => name.toLowerCase())).size !== names.length)
		throw new Error('Duplicate export column')
	if (new Set(metadata.map((column) => column.name.toLowerCase())).size !== metadata.length)
		throw new Error('Duplicate destination column')
	const selected = names.map((name) => {
		const column = metadata.find((candidate) => candidate.name === name)
		if (!column || column.computed) throw new Error('Export column is not writable')
		sqlType(column)
		return column
	})
	for (const column of metadata) {
		if (!column.computed && !column.nullable && !column.hasDefault && !names.includes(column.name))
			throw new Error('Required destination column is missing from export')
		if (column.identity && !names.includes(column.name))
			throw new Error('Identity destination column is missing from export')
	}
	return selected
}

export type ImportTransaction = {
	begin(): Promise<void>
	execute(statement: string, rows: unknown[]): Promise<{ inserted: number; checked: number }>
	commit(): Promise<void>
	rollback(): Promise<void>
}

export type StagedImportTransaction = {
	begin(): Promise<void>
	stage(rows: unknown[]): Promise<void>
	finish(): Promise<StagedImportResult>
	commit(): Promise<void>
	rollback(): Promise<void>
}

/** `conflicts`: source rows whose key already exists in the destination with different values (never overwritten). */
export type StagedImportResult = { inserted: number; checked: number; conflicts: number }

export async function importStagedTableRows(
	table: ExportTable,
	columns: SqlColumn[],
	rows: AsyncIterable<unknown>,
	transaction: StagedImportTransaction,
	batchSize = 500,
	expected?: { expectedInserted?: number; expectedConflicts?: number }
): Promise<StagedImportResult> {
	if (!Number.isSafeInteger(table.count) || table.count < 0) throw new Error('Invalid export row count')
	if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) throw new Error('Invalid import batch size')
	for (const value of [expected?.expectedInserted, expected?.expectedConflicts]) {
		if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
			throw new Error('Invalid staged import expectation')
	}
	buildStagedStatements(table, columns)
	let count = 0
	let batch: unknown[] = []
	let result: StagedImportResult
	await transaction.begin()
	try {
		for await (const row of rows) {
			validateImportRows(columns, [row])
			if (++count > table.count) throw new Error('Import row count differs from export summary')
			batch.push(row)
			if (batch.length === batchSize) {
				await transaction.stage(batch)
				batch = []
			}
		}
		if (batch.length) await transaction.stage(batch)
		if (count !== table.count) throw new Error('Import row count differs from export summary')
		result = await transaction.finish()
		if (
			result.checked !== count ||
			!Number.isInteger(result.inserted) ||
			result.inserted < 0 ||
			!Number.isSafeInteger(result.conflicts) ||
			result.conflicts < 0 ||
			result.inserted + result.conflicts > count ||
			(expected?.expectedInserted !== undefined && result.inserted !== expected.expectedInserted) ||
			(expected?.expectedConflicts !== undefined && result.conflicts !== expected.expectedConflicts)
		)
			throw new Error('Staged import verification failed')
	} catch (error) {
		try {
			await transaction.rollback()
		} catch (rollbackError) {
			throw new AggregateError([error, rollbackError], 'Staged import and rollback failed', { cause: rollbackError })
		}
		throw error
	}
	await transaction.commit()
	return result
}

export async function inspectExport(
	directory: string
): Promise<(ExportTable & { file: string; columns: string[]; hash: string })[]> {
	if (!path.isAbsolute(directory)) throw new Error('Export directory must be absolute')
	const root = await lstat(directory)
	if (!root.isDirectory() || root.isSymbolicLink()) throw new Error('Invalid export directory')
	try {
		await lstat(path.join(directory, 'INCOMPLETE'))
		throw new Error('Export is incomplete')
	} catch (error) {
		if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error
	}
	const summary = path.join(directory, 'EXPORT-SUMMARY.json')
	const summaryInfo = await lstat(summary)
	if (!summaryInfo.isFile() || summaryInfo.isSymbolicLink() || summaryInfo.size > 1024 * 1024)
		throw new Error('Invalid export summary')
	const tables = validateExportManifest(JSON.parse(await readFile(summary, 'utf8')) as unknown)
	const result: (ExportTable & { file: string; columns: string[]; hash: string })[] = []
	for (const table of tables) {
		const tableDirectory = path.join(directory, table.database)
		const info = await lstat(tableDirectory)
		if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid export table directory')
		const file = path.join(tableDirectory, `${table.table}.jsonl`)
		const fileInfo = await lstat(file)
		if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) throw new Error('Invalid export table file')
		const inspected = await inspectJsonl(file, table.count)
		result.push({ ...table, file, columns: inspected.columns, hash: inspected.hash })
	}
	return result
}

export async function inspectJsonl(
	file: string,
	expectedCount: number
): Promise<{ count: number; columns: string[]; hash: string }> {
	if (!Number.isSafeInteger(expectedCount) || expectedCount < 0) throw new Error('Invalid export row count')
	let count = 0
	let columns: string[] = []
	let hash: string | undefined
	for await (const row of readJsonl(file, undefined, (value) => (hash = value))) {
		if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid import row')
		const names = Object.keys(row)
		if (count === 0) {
			columns = names
			if (!columns.length || columns.some((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))
				throw new Error('Invalid SQL column name')
		} else if (names.length !== columns.length || names.some((name) => !columns.includes(name))) {
			throw new Error('Import row columns do not match')
		}
		count++
		if (count > expectedCount) throw new Error('Import row count differs from export summary')
	}
	if (count !== expectedCount) throw new Error('Import row count differs from export summary')
	if (!hash) throw new Error('JSONL checksum was not computed')
	return { count, columns, hash }
}

export async function* readJsonl(
	file: string,
	expectedHash?: string,
	onComplete?: (hash: string) => void
): AsyncGenerator<unknown> {
	if (expectedHash !== undefined && !/^[a-f0-9]{64}$/.test(expectedHash)) throw new Error('Invalid JSONL checksum')
	const stream = createReadStream(file)
	const hash = createHash('sha256')
	const decoder = new TextDecoder('utf-8', { fatal: true })
	let pending = Buffer.alloc(0)
	let lineNumber = 0
	for await (const chunk of stream) {
		if (!Buffer.isBuffer(chunk)) throw new Error('Invalid JSONL stream')
		hash.update(chunk)
		const input = pending.length ? Buffer.concat([pending, chunk]) : chunk
		let start = 0
		for (;;) {
			const newline = input.indexOf(10, start)
			if (newline === -1) break
			const line = input.subarray(start, newline)
			lineNumber++
			if (line.length > 1024 * 1024) throw new Error('JSONL line exceeds maximum size')
			let value: unknown
			try {
				value = JSON.parse(decoder.decode(line)) as unknown
			} catch {
				throw new Error(`Invalid JSONL at line ${lineNumber}`)
			}
			yield value
			start = newline + 1
		}
		pending = Buffer.from(input.subarray(start))
		if (pending.length > 1024 * 1024) throw new Error('JSONL line exceeds maximum size')
	}
	if (pending.length) throw new Error('JSONL file must end with a newline')
	const actualHash = hash.digest('hex')
	if (expectedHash !== undefined && actualHash !== expectedHash) throw new Error('JSONL checksum changed')
	onComplete?.(actualHash)
}

export async function importTableRows(
	table: ExportTable,
	columns: SqlColumn[],
	rows: AsyncIterable<unknown>,
	transaction: ImportTransaction,
	batchSize = 500
): Promise<{ inserted: number; checked: number }> {
	if (!Number.isSafeInteger(table.count) || table.count < 0) throw new Error('Invalid export row count')
	if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) throw new Error('Invalid import batch size')
	const statement = buildBatchStatement(table, columns)
	const key = table.table === 'dv_rfidreader' ? 'id' : 'keyid'
	const seen = new Set<number>()
	let batch: unknown[] = []
	let inserted = 0
	let checked = 0
	const flush = async (): Promise<void> => {
		if (!batch.length) return
		const result = await transaction.execute(statement, batch)
		if (
			!Number.isInteger(result.checked) ||
			result.checked !== batch.length ||
			!Number.isInteger(result.inserted) ||
			result.inserted < 0 ||
			result.inserted > result.checked
		)
			throw new Error('Import batch verification failed')
		inserted += result.inserted
		checked += result.checked
		batch = []
	}
	await transaction.begin()
	try {
		for await (const row of rows) {
			validateImportRows(columns, [row])
			const id = (row as Record<string, unknown>)[key]
			if (typeof id !== 'number' || !Number.isSafeInteger(id) || seen.has(id))
				throw new Error('Invalid or duplicate import key')
			seen.add(id)
			if (seen.size > table.count) throw new Error('Import row count differs from export summary')
			batch.push(row)
			if (batch.length === batchSize) await flush()
		}
		await flush()
		if (checked !== table.count) throw new Error('Import row count differs from export summary')
		await transaction.commit()
		return { inserted, checked }
	} catch (error) {
		try {
			await transaction.rollback()
		} catch (rollbackError) {
			throw new AggregateError([error, rollbackError], 'Import failed and rollback failed', { cause: rollbackError })
		}
		throw error
	}
}

export function validateImportRows(columns: SqlColumn[], rows: unknown[]): void {
	const names = new Set(columns.map((column) => column.name))
	for (const value of rows) {
		if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid import row')
		const row = value as Record<string, unknown>
		if (Object.keys(row).length !== names.size || Object.keys(row).some((name) => !names.has(name)))
			throw new Error('Import row columns do not match')
		for (const column of columns) {
			const item = row[column.name]
			if (item === null) {
				if (column.nullable === false) throw new Error('Null value for non-nullable destination column')
				continue
			}
			const type = column.type.toLowerCase()
			sqlType(column)
			if (['nvarchar', 'nchar', 'varchar', 'char'].includes(type)) {
				if (typeof item !== 'string') throw new Error('Invalid import value')
				if (!type.startsWith('n') && /[^\p{ASCII}]/u.test(item))
					throw new Error('Non-ASCII varchar import requires explicit encoding verification')
				const bytes = type.startsWith('n') ? item.length * 2 : item.length
				if (column.maxLength !== -1 && bytes > column.maxLength)
					throw new Error('Import string exceeds SQL column length')
			} else if (['numeric', 'decimal'].includes(type)) {
				if (typeof item !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(item)) throw new Error('Invalid import decimal')
				const [integer, fraction = ''] = item.replace(/^-/, '').split('.')
				const integerDigits = integer.replace(/^0+/, '').length
				const fractionDigits = fraction.replace(/0+$/, '').length
				if (integerDigits > column.precision - column.scale || fractionDigits > column.scale)
					throw new Error('Import decimal exceeds SQL precision or scale')
			} else if (type === 'bit') {
				if (typeof item !== 'boolean' && item !== 0 && item !== 1) throw new Error('Invalid import value')
			} else if (['int', 'bigint', 'smallint', 'tinyint'].includes(type)) {
				if (typeof item !== 'number' || !Number.isSafeInteger(item)) throw new Error('Invalid import integer')
			} else if (['float', 'real'].includes(type)) {
				if (typeof item !== 'number' || !Number.isFinite(item)) throw new Error('Invalid import number')
			} else if (['date', 'datetime', 'smalldatetime'].includes(type)) {
				if (typeof item !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?)?$/.test(item))
					throw new Error('Invalid import date')
			} else {
				throw new Error('Unsupported SQL column type')
			}
		}
	}
}

const EXPORT_TABLES: Record<string, readonly string[]> = {
	wuerp_vnrd: [
		'ta_manufacturmst',
		'ta_manufacturdet',
		'ta_manufactursizerun',
		'ta_ordermst',
		'ta_ordersizerun',
		'ta_productmst',
		'ta_shoefactorymst',
		'ta_shoestylecolor',
		'ta_brand'
	],
	DV_DATA_LAKE: [
		'dv_OrderProcessR05',
		'PackingPlan',
		'dv_rfidmatchmst_cust',
		'dv_InvRFIDrecorddet',
		'dv_InvRFIDrecorddet_backup_Daily',
		'dv_invprodmst',
		'dv_defective_goods',
		'dv_rfidreader',
		'dv_warehouseccodedet',
		'dv_warehouseccodemst'
	],
	syscloud_vn: ['ts_dept']
}
/** Out of scope by decision: present in exports but never read, imported or reconciled. */
const IGNORED_EXPORT_TABLES: Record<string, readonly string[]> = { syscloud_vn: ['ts_user'] }

export function validateTable(table: ExportTable): void {
	if (!Object.hasOwn(EXPORT_TABLES, table.database) || !EXPORT_TABLES[table.database].includes(table.table))
		throw new Error('Unsupported export table')
}

export function importKey(table: ExportTable): 'id' | 'keyid' {
	return table.table === 'dv_rfidreader' ? 'id' : 'keyid'
}

export function validateExportManifest(value: unknown): ExportTable[] {
	if (!value || typeof value !== 'object' || !('tables' in value) || !Array.isArray(value.tables))
		throw new Error('Export must contain exactly the expected tables')
	const entries: ExportTable[] = []
	for (const item of value.tables as unknown[]) {
		if (!item || typeof item !== 'object' || !('database' in item) || !('table' in item) || !('count' in item))
			throw new Error('Invalid export table entry')
		if (
			typeof item.database !== 'string' ||
			typeof item.table !== 'string' ||
			typeof item.count !== 'number' ||
			!Number.isSafeInteger(item.count) ||
			item.count < 0
		)
			throw new Error('Invalid export table entry')
		const table = { database: item.database, table: item.table, count: item.count }
		if (IGNORED_EXPORT_TABLES[table.database]?.includes(table.table)) continue
		validateTable(table)
		entries.push(table)
	}
	const names = new Set(entries.map(({ database, table }) => `${database}.${table}`))
	const expected = Object.values(EXPORT_TABLES).reduce((sum, tables) => sum + tables.length, 0)
	if (entries.length !== expected || names.size !== expected)
		throw new Error('Export must contain exactly the expected tables')
	return entries
}

function sqlType(column: SqlColumn): string {
	const type = column.type.toLowerCase()
	if (
		['int', 'bigint', 'smallint', 'tinyint', 'bit', 'date', 'datetime', 'smalldatetime', 'real', 'float'].includes(
			type
		)
	)
		return type
	if (['numeric', 'decimal'].includes(type)) {
		if (
			!Number.isInteger(column.precision) ||
			column.precision < 1 ||
			column.precision > 38 ||
			!Number.isInteger(column.scale) ||
			column.scale < 0 ||
			column.scale > column.precision
		)
			throw new Error('Invalid SQL numeric precision')
		return `${type}(${column.precision},${column.scale})`
	}
	if (['nvarchar', 'nchar', 'varchar', 'char'].includes(type)) {
		if (!Number.isInteger(column.maxLength) || column.maxLength === 0 || column.maxLength < -1)
			throw new Error('Invalid SQL string length')
		if (column.maxLength === -1) {
			if (type === 'nchar' || type === 'char') throw new Error('Invalid SQL string length')
			return `${type}(max)`
		}
		const isUnicode = type.startsWith('n')
		if ((isUnicode && column.maxLength % 2 !== 0) || column.maxLength > 8000)
			throw new Error('Invalid SQL string length')
		return `${type}(${isUnicode ? column.maxLength / 2 : column.maxLength})`
	}
	throw new Error('Unsupported SQL column type')
}

function buildImportStatements(
	table: ExportTable,
	columns: SqlColumn[],
	staged: boolean
): {
	create: string
	stage: string
	finish: string
} {
	validateTable(table)
	if (!columns.length || columns.some((column) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(column.name)))
		throw new Error('Invalid SQL column name')
	if (new Set(columns.map((column) => column.name.toLowerCase())).size !== columns.length)
		throw new Error('Duplicate SQL column')
	const key = importKey(table)
	if (!columns.some((column) => column.name === key) || columns.filter((column) => column.identity).length > 1)
		throw new Error('Missing or invalid SQL identity')
	const destination = `[dbo].[${table.table}]`
	const expected = staged ? '#fg_import_expected' : '@expected'
	const names = columns.map(({ name }) => `[${name}]`).join(', ')
	const declarations = columns.map((column) => `[${column.name}] ${sqlType(column)} NULL`).join(', ')
	const source = columns.map((column) => `[${column.name}] ${sqlType(column)} '$."${column.name}"'`).join(', ')
	const fieldNames = columns.map(({ name }) => `[${name}]`).join(', ')
	const comparable = (prefix: string): string =>
		columns
			.map(({ name, type }) => {
				const value = `${prefix}[${name}]`
				return ['nvarchar', 'nchar', 'varchar', 'char'].includes(type.toLowerCase())
					? `CONVERT(varbinary(max), ${value})`
					: value
			})
			.join(', ')
	const identity = columns.some((column) => column.identity)
	const create = staged
		? `CREATE TABLE ${expected} (${declarations});`
		: `DECLARE ${expected} TABLE (${declarations});`
	const stage = `INSERT INTO ${expected} (${names}) SELECT ${fieldNames} FROM OPENJSON(@rows) WITH (${source});`
	if (staged && table.count === 0) {
		return { create, stage, finish: 'SELECT 0 AS inserted, 0 AS checked, 0 AS conflicts;' }
	}
	if (staged) {
		const sameValues = `(SELECT ${comparable('target.')} INTERSECT SELECT ${comparable('source.')})`
		const matched = `FROM ${expected} AS source INNER JOIN ${destination} AS target ON target.[${key}] = source.[${key}]`
		const finish = `
IF EXISTS (SELECT [${key}] FROM ${expected} GROUP BY [${key}] HAVING [${key}] IS NULL OR COUNT(*) > 1)
	THROW 50000, 'Invalid or duplicate import key', 1;
IF EXISTS (
	SELECT target.[${key}]
	FROM ${destination} AS target INNER JOIN ${expected} AS source ON target.[${key}] = source.[${key}]
	GROUP BY target.[${key}] HAVING COUNT(*) > 1
)
	THROW 50003, 'Duplicate existing import key', 1;
DECLARE @conflicts int = (SELECT COUNT(*) ${matched} WHERE NOT EXISTS ${sameValues});
BEGIN TRY
	${identity ? `SET IDENTITY_INSERT ${destination} ON;` : ''}
	INSERT INTO ${destination} (${names})
	SELECT ${columns.map(({ name }) => `source.[${name}]`).join(', ')}
	FROM ${expected} AS source WHERE NOT EXISTS (SELECT 1 FROM ${destination} AS target WHERE target.[${key}] = source.[${key}]);
	DECLARE @inserted int = @@ROWCOUNT;
	${identity ? `SET IDENTITY_INSERT ${destination} OFF;` : ''}
	IF (SELECT COUNT(*) ${matched} WHERE EXISTS ${sameValues}) <> (SELECT COUNT(*) FROM ${expected}) - @conflicts
		THROW 50002, 'Imported data does not match source', 1;
	SELECT @inserted AS inserted, (SELECT COUNT(*) FROM ${expected}) AS checked, @conflicts AS conflicts;
END TRY
BEGIN CATCH
	${identity ? `SET IDENTITY_INSERT ${destination} OFF;` : ''}
	THROW;
END CATCH;`
		return { create, stage, finish }
	}
	const finish = `
IF EXISTS (SELECT [${key}] FROM ${expected} GROUP BY [${key}] HAVING [${key}] IS NULL OR COUNT(*) > 1)
	THROW 50000, 'Invalid or duplicate import key', 1;
IF EXISTS (
	SELECT target.[${key}]
	FROM ${destination} AS target INNER JOIN ${expected} AS source ON target.[${key}] = source.[${key}]
	GROUP BY target.[${key}] HAVING COUNT(*) > 1
)
	THROW 50003, 'Duplicate existing import key', 1;
IF EXISTS (
	SELECT ${comparable('target.')}
	FROM ${destination} AS target INNER JOIN ${expected} AS source ON target.[${key}] = source.[${key}]
	EXCEPT SELECT ${comparable('')} FROM ${expected}
)
	THROW 50001, 'Existing data conflicts with import', 1;
BEGIN TRY
	${identity ? `SET IDENTITY_INSERT ${destination} ON;` : ''}
	INSERT INTO ${destination} (${names})
	SELECT ${columns.map(({ name }) => `source.[${name}]`).join(', ')}
	FROM ${expected} AS source WHERE NOT EXISTS (SELECT 1 FROM ${destination} AS target WHERE target.[${key}] = source.[${key}]);
	DECLARE @inserted int = @@ROWCOUNT;
	${identity ? `SET IDENTITY_INSERT ${destination} OFF;` : ''}
	IF EXISTS (
		SELECT ${comparable('')} FROM ${expected} EXCEPT
		SELECT ${comparable('target.')}
		FROM ${destination} AS target INNER JOIN ${expected} AS source ON target.[${key}] = source.[${key}]
	)
		THROW 50002, 'Imported data does not match source', 1;
	SELECT @inserted AS inserted, (SELECT COUNT(*) FROM ${expected}) AS checked;
END TRY
BEGIN CATCH
	${identity ? `SET IDENTITY_INSERT ${destination} OFF;` : ''}
	THROW;
END CATCH;`
	return { create, stage, finish }
}

export function buildBatchStatement(table: ExportTable, columns: SqlColumn[]): string {
	const { create, stage, finish } = buildImportStatements(table, columns, false)
	return `${create}\n${stage}\n${finish}`
}

export function buildStagedStatements(
	table: ExportTable,
	columns: SqlColumn[]
): {
	create: string
	stage: string
	finish: string
} {
	return buildImportStatements(table, columns, true)
}
