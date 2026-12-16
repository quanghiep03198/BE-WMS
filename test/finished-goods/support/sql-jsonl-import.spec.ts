import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
	buildBatchStatement,
	importStagedTableRows,
	importTableRows,
	inspectExport,
	inspectJsonl,
	readJsonl,
	selectImportColumns,
	validateExportManifest,
	validateImportRows
} from './sql-jsonl-import'
import { assertRunnerWriteTarget } from './test-environment'

jest.mock('./test-environment', () => ({ assertRunnerWriteTarget: jest.fn() }))

const guard = jest.mocked(assertRunnerWriteTarget)

const exportFixtureTables = {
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

async function withExportFixture(tableWithRow: string, row: string, run: (directory: string) => Promise<void>) {
	const directory = await mkdtemp(path.join(os.tmpdir(), 'fg-import-test-'))
	const summary = path.join(directory, 'EXPORT-SUMMARY.json')
	const entries = Object.entries(exportFixtureTables).flatMap(([database, tables]) =>
		tables.map((table) => ({ database, table, count: table === tableWithRow ? 1 : 0 }))
	)
	try {
		await writeFile(summary, JSON.stringify({ tables: entries }))
		for (const database of Object.keys(exportFixtureTables)) await mkdir(path.join(directory, database))
		for (const { database, table, count } of entries)
			await writeFile(path.join(directory, database, `${table}.jsonl`), count ? `${row}\n` : '')
		await run(directory)
	} finally {
		for (const { database, table } of entries)
			await rm(path.join(directory, database, `${table}.jsonl`), { force: true })
		for (const database of Object.keys(exportFixtureTables)) await rmdir(path.join(directory, database))
		await rm(summary, { force: true })
		await rmdir(directory)
	}
}

describe('finished-goods SQL JSONL import', () => {
	beforeEach(() => guard.mockReset())

	it('refuses the SQL import entry point when the host guard attestation is unavailable', async () => {
		const { runSqlImport } = await import('./run-isolated-sql-import')
		guard.mockImplementation(() => {
			throw new Error('Host guard attestation is missing')
		})
		await expect(runSqlImport(path.resolve('nonexistent-import-directory'))).rejects.toThrow(
			'Host guard attestation is missing'
		)
	})

	it('checks the complete export before attempting a SQL connection', async () => {
		const { runSqlImport } = await import('./run-isolated-sql-import')
		const directory = await mkdtemp(path.join(os.tmpdir(), 'fg-import-test-'))
		guard.mockReturnValue({ hostname: 'test-host' } as never)
		try {
			await expect(runSqlImport(directory)).rejects.toMatchObject({ code: 'ENOENT' })
		} finally {
			await rmdir(directory)
		}
	})

	it('ignores the out-of-scope ts_user export entry without reading its file', async () => {
		const directory = await mkdtemp(path.join(os.tmpdir(), 'fg-import-test-'))
		const summary = path.join(directory, 'EXPORT-SUMMARY.json')
		const entries = Object.entries(exportFixtureTables).flatMap(([database, tables]) =>
			tables.map((table) => ({ database, table, count: 0 }))
		)
		try {
			await writeFile(
				summary,
				JSON.stringify({ tables: [...entries, { database: 'syscloud_vn', table: 'ts_user', count: 7 }] })
			)
			for (const database of Object.keys(exportFixtureTables)) await mkdir(path.join(directory, database))
			for (const { database, table } of entries)
				await writeFile(path.join(directory, database, `${table}.jsonl`), '')
			const tables = await inspectExport(directory)
			expect(tables).toHaveLength(entries.length)
			expect(tables.some(({ table }) => table === 'ts_user')).toBe(false)
		} finally {
			for (const { database, table } of entries)
				await rm(path.join(directory, database, `${table}.jsonl`), { force: true })
			for (const database of Object.keys(exportFixtureTables)) await rmdir(path.join(directory, database))
			await rm(summary, { force: true })
			await rmdir(directory)
		}
	})

	it('preflights all sources before importing available databases, smallest table first', async () => {
		const { runSqlImportWithDependencies } = await import('./run-isolated-sql-import')
		const operations: string[] = []
		const sources = [
			{
				database: 'DV_DATA_LAKE',
				table: 'dv_rfidreader',
				count: 2,
				file: 'a',
				columns: ['id'],
				hash: 'a'.repeat(64)
			},
			{ database: 'syscloud_vn', table: 'ts_dept', count: 1, file: 'b', columns: ['keyid'], hash: 'b'.repeat(64) },
			{ database: 'wuerp_vnrd', table: 'ta_brand', count: 0, file: 'c', columns: [], hash: 'c'.repeat(64) }
		]
		const report = await runSqlImportWithDependencies('fixture', {
			inspectExport: async () => {
				operations.push('inspect')
				return sources
			},
			prepare: async (source) => {
				operations.push(`prepare:${source.table}`)
				return source.table === 'ts_dept' ? { status: 'unavailable' } : { status: 'ready' }
			},
			checkCapacity: async () => {},
			importTable: async (source, mode) => {
				operations.push(`${mode}:${source.table}`)
				return { inserted: mode === 'import' ? source.count : 0, checked: source.count, conflicts: 0 }
			}
		})
		expect(operations).toEqual([
			'inspect',
			'prepare:dv_rfidreader',
			'prepare:ts_dept',
			'prepare:ta_brand',
			'import:ta_brand',
			'verify:ta_brand',
			'import:dv_rfidreader',
			'verify:dv_rfidreader'
		])
		expect(report.tables).toEqual([
			expect.objectContaining({ table: 'ta_brand', read: 0, inserted: 0, checked: 0, conflicts: 0 }),
			expect.objectContaining({ table: 'dv_rfidreader', read: 2, inserted: 2, checked: 2, conflicts: 0 })
		])
		expect(report.blocked).toEqual([expect.objectContaining({ database: 'syscloud_vn_test', table: 'ts_dept' })])
	})

	it('does not import any table when destination preflight reports an incompatible schema', async () => {
		const { runSqlImportWithDependencies } = await import('./run-isolated-sql-import')
		const importTable = jest.fn()
		await expect(
			runSqlImportWithDependencies('fixture', {
				inspectExport: async () => [
					{
						database: 'DV_DATA_LAKE',
						table: 'dv_rfidreader',
						count: 0,
						file: 'a',
						columns: [],
						hash: 'a'.repeat(64)
					},
					{ database: 'wuerp_vnrd', table: 'ta_brand', count: 0, file: 'b', columns: [], hash: 'b'.repeat(64) }
				],
				prepare: async (source) => {
					if (source.table === 'ta_brand') throw new Error('incompatible schema')
					return { status: 'ready' }
				},
				checkCapacity: async () => {},
				importTable
			})
		).rejects.toThrow('incompatible schema')
		expect(importTable).not.toHaveBeenCalled()
	})

	it('stops before the next table when idempotent verification would insert a row', async () => {
		const { runSqlImportWithDependencies } = await import('./run-isolated-sql-import')
		const importTable = jest.fn(async (_source: unknown, mode: 'import' | 'verify') => ({
			inserted: mode === 'verify' ? 1 : 0,
			checked: 1,
			conflicts: 0
		}))
		await expect(
			runSqlImportWithDependencies('fixture', {
				inspectExport: async () => [
					{
						database: 'DV_DATA_LAKE',
						table: 'dv_rfidreader',
						count: 1,
						file: 'a',
						columns: ['id'],
						hash: 'a'.repeat(64)
					},
					{
						database: 'wuerp_vnrd',
						table: 'ta_brand',
						count: 2,
						file: 'b',
						columns: ['keyid'],
						hash: 'b'.repeat(64)
					}
				],
				prepare: async () => ({ status: 'ready' }),
				checkCapacity: async () => {},
				importTable
			})
		).rejects.toThrow('Idempotency verification failed')
		expect(importTable).toHaveBeenCalledTimes(2)
	})

	it('does not start repeat verification after an invalid initial import result', async () => {
		const { runSqlImportWithDependencies } = await import('./run-isolated-sql-import')
		const importTable = jest.fn().mockResolvedValue({ inserted: 0, checked: 0, conflicts: 0 })
		await expect(
			runSqlImportWithDependencies('fixture', {
				inspectExport: async () => [
					{
						database: 'DV_DATA_LAKE',
						table: 'dv_rfidreader',
						count: 1,
						file: 'a',
						columns: ['id'],
						hash: 'a'.repeat(64)
					}
				],
				prepare: async () => ({ status: 'ready' }),
				checkCapacity: async () => {},
				importTable
			})
		).rejects.toThrow('Initial import verification failed')
		expect(importTable).toHaveBeenCalledTimes(1)
	})

	it('stops before importing a large table when rollback capacity is insufficient', async () => {
		const { runSqlImportWithDependencies } = await import('./run-isolated-sql-import')
		const operations: string[] = []
		await expect(
			runSqlImportWithDependencies('fixture', {
				inspectExport: async () => [
					{
						database: 'DV_DATA_LAKE',
						table: 'dv_InvRFIDrecorddet_backup_Daily',
						count: 1_063_001,
						file: 'a',
						columns: ['keyid'],
						hash: 'a'.repeat(64)
					},
					{
						database: 'DV_DATA_LAKE',
						table: 'dv_rfidreader',
						count: 0,
						file: 'b',
						columns: [],
						hash: 'b'.repeat(64)
					}
				],
				prepare: async () => ({ status: 'ready' }),
				checkCapacity: async (source) => {
					operations.push(`capacity:${source.table}`)
					if (source.count > 0) throw new Error('Insufficient rollback capacity')
				},
				importTable: async (source, mode) => {
					operations.push(`${mode}:${source.table}`)
					return { inserted: 0, checked: source.count, conflicts: 0 }
				}
			})
		).rejects.toThrow('Insufficient rollback capacity')
		expect(operations).toEqual([
			'capacity:dv_rfidreader',
			'import:dv_rfidreader',
			'verify:dv_rfidreader',
			'capacity:dv_InvRFIDrecorddet_backup_Daily'
		])
	})

	it('rejects capacity evidence sampled from only part of the table', async () => {
		const { assertSqlRollbackCapacity } = await import('./run-isolated-sql-import')
		const expected = {
			database: 'finished_goods_test',
			table: 'dv_InvRFIDrecorddet_backup_Daily',
			containerId: 'a'.repeat(64),
			sourceHash: 'b'.repeat(64),
			schemaHash: 'c'.repeat(64),
			rowCount: 1_063_001
		}
		const observed = {
			...expected,
			measuredRows: 100,
			rollbackCompleted: true,
			insertedRowsRemaining: 0,
			targetLogAvailableBytes: 8_000,
			tempdbLogAvailableBytes: 8_000,
			diskAvailableBytes: 16_000,
			targetLogRequiredBytes: 4_000,
			tempdbLogRequiredBytes: 4_000,
			diskRequiredBytes: 8_000
		}
		expect(() => assertSqlRollbackCapacity(expected, observed)).toThrow('Incomplete SQL rollback capacity evidence')
	})

	it('rejects capacity evidence when rollback was not verified', async () => {
		const { assertSqlRollbackCapacity } = await import('./run-isolated-sql-import')
		const expected = {
			database: 'finished_goods_test',
			table: 'dv_rfidmatchmst_cust',
			containerId: 'a'.repeat(64),
			sourceHash: 'b'.repeat(64),
			schemaHash: 'c'.repeat(64),
			rowCount: 555_178
		}
		const observed = {
			...expected,
			measuredRows: expected.rowCount,
			rollbackCompleted: false,
			insertedRowsRemaining: 0,
			targetLogAvailableBytes: 8_000,
			tempdbLogAvailableBytes: 8_000,
			diskAvailableBytes: 16_000,
			targetLogRequiredBytes: 4_000,
			tempdbLogRequiredBytes: 4_000,
			diskRequiredBytes: 8_000
		}
		expect(() => assertSqlRollbackCapacity(expected, observed)).toThrow('Incomplete SQL rollback capacity evidence')
	})

	it('rejects capacity evidence collected for a different source checksum', async () => {
		const { assertSqlRollbackCapacity } = await import('./run-isolated-sql-import')
		const expected = {
			database: 'finished_goods_test',
			table: 'dv_rfidmatchmst_cust',
			containerId: 'a'.repeat(64),
			sourceHash: 'b'.repeat(64),
			schemaHash: 'c'.repeat(64),
			rowCount: 555_178
		}
		const observed = {
			...expected,
			sourceHash: 'd'.repeat(64),
			measuredRows: expected.rowCount,
			rollbackCompleted: true,
			insertedRowsRemaining: 0,
			targetLogAvailableBytes: 8_000,
			tempdbLogAvailableBytes: 8_000,
			diskAvailableBytes: 16_000,
			targetLogRequiredBytes: 4_000,
			tempdbLogRequiredBytes: 4_000,
			diskRequiredBytes: 8_000
		}
		expect(() => assertSqlRollbackCapacity(expected, observed)).toThrow(
			'SQL rollback capacity evidence does not match'
		)
	})

	it('accepts complete matching synthetic rollback evidence only when all capacity is sufficient', async () => {
		const { assertSqlRollbackCapacity } = await import('./run-isolated-sql-import')
		const expected = {
			database: 'finished_goods_test',
			table: 'dv_rfidmatchmst_cust',
			containerId: 'a'.repeat(64),
			sourceHash: 'b'.repeat(64),
			schemaHash: 'c'.repeat(64),
			rowCount: 555_178
		}
		const observed = {
			...expected,
			measuredRows: expected.rowCount,
			rollbackCompleted: true,
			insertedRowsRemaining: 0,
			targetLogAvailableBytes: 8_000,
			tempdbLogAvailableBytes: 8_000,
			diskAvailableBytes: 16_000,
			targetLogRequiredBytes: 4_000,
			tempdbLogRequiredBytes: 4_000,
			diskRequiredBytes: 8_000
		}
		expect(() => assertSqlRollbackCapacity(expected, observed)).not.toThrow()
		expect(() => assertSqlRollbackCapacity(expected, { ...observed, diskAvailableBytes: 7_999 })).toThrow(
			'Insufficient SQL rollback capacity'
		)
	})

	it('accepts only the fingerprinted provided department schema and strips its source database directive', async () => {
		const { buildReviewedTableSchemaBatches } = await import('./run-isolated-sql-import')
		const script = await readFile(
			path.join(process.cwd(), 'src', 'databases', 'migrations', 'sql', 'ts_dept.sql'),
			'utf8'
		)
		const batches = buildReviewedTableSchemaBatches({ database: 'syscloud_vn', table: 'ts_dept', count: 0 }, script)
		expect(batches).toEqual([
			'SET ANSI_NULLS ON;',
			'SET QUOTED_IDENTIFIER ON;',
			expect.stringContaining('CREATE TABLE [dbo].[ts_dept]')
		])
		expect(batches.join('\n')).not.toMatch(/\bUSE\b/i)
	})

	it('rejects a missing-table schema script that modifies another table', async () => {
		const { buildReviewedTableSchemaBatches } = await import('./run-isolated-sql-import')
		const script = [
			'USE DV_DATA_LAKE;',
			'GO',
			'CREATE TABLE [dbo].[dv_rfidreader] ([id] int NOT NULL);',
			'GO',
			'ALTER TABLE [dbo].[another_table] ADD [unexpected] int NULL;'
		].join('\n')
		expect(() =>
			buildReviewedTableSchemaBatches({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 0 }, script)
		).toThrow('Unapproved SQL schema statement')
	})

	it('rejects a missing-table schema script that executes dynamic SQL', async () => {
		const { buildReviewedTableSchemaBatches } = await import('./run-isolated-sql-import')
		const script = [
			'USE DV_DATA_LAKE;',
			'GO',
			'CREATE TABLE [dbo].[dv_rfidreader] ([id] int NOT NULL);',
			'GO',
			"EXEC sys.sp_executesql N'SELECT 1';"
		].join('\n')
		expect(() =>
			buildReviewedTableSchemaBatches({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 0 }, script)
		).toThrow('Unapproved SQL schema statement')
	})

	it('selects destination metadata for export columns and permits omitted default or computed columns', () => {
		const metadata = [
			{
				name: 'id',
				type: 'int',
				maxLength: 4,
				precision: 10,
				scale: 0,
				identity: true,
				nullable: false,
				hasDefault: false,
				computed: false
			},
			{
				name: 'name',
				type: 'nvarchar',
				maxLength: 40,
				precision: 0,
				scale: 0,
				identity: false,
				nullable: true,
				hasDefault: false,
				computed: false
			},
			{
				name: 'created',
				type: 'datetime',
				maxLength: 8,
				precision: 23,
				scale: 3,
				identity: false,
				nullable: false,
				hasDefault: true,
				computed: false
			},
			{
				name: 'derived',
				type: 'int',
				maxLength: 4,
				precision: 10,
				scale: 0,
				identity: false,
				nullable: true,
				hasDefault: false,
				computed: true
			}
		]

		expect(selectImportColumns(['id', 'name'], metadata)).toEqual([
			expect.objectContaining({ name: 'id', identity: true }),
			expect.objectContaining({ name: 'name', maxLength: 40 })
		])
	})

	it('refuses missing, computed or required unexported destination columns', () => {
		const metadata = [
			{
				name: 'id',
				type: 'int',
				maxLength: 4,
				precision: 10,
				scale: 0,
				identity: true,
				nullable: false,
				hasDefault: false,
				computed: false
			},
			{
				name: 'required',
				type: 'int',
				maxLength: 4,
				precision: 10,
				scale: 0,
				identity: false,
				nullable: false,
				hasDefault: false,
				computed: false
			},
			{
				name: 'derived',
				type: 'int',
				maxLength: 4,
				precision: 10,
				scale: 0,
				identity: false,
				nullable: true,
				hasDefault: false,
				computed: true
			}
		]

		expect(() => selectImportColumns(['id', 'missing', 'required'], metadata)).toThrow(
			'Export column is not writable'
		)
		expect(() => selectImportColumns(['id', 'required', 'derived'], metadata)).toThrow(
			'Export column is not writable'
		)
		expect(() => selectImportColumns(['id'], metadata)).toThrow('Required destination column is missing from export')
	})

	it('rejects an incomplete export before reading its manifest', async () => {
		const directory = await mkdtemp(path.join(os.tmpdir(), 'fg-import-test-'))
		const marker = path.join(directory, 'INCOMPLETE')
		try {
			await writeFile(marker, 'Export incomplete\n')
			await expect(inspectExport(directory)).rejects.toThrow('Export is incomplete')
		} finally {
			await rm(marker, { force: true })
			await rmdir(directory)
		}
	})

	it('checks every export file against the manifest and records its checksum', async () => {
		await withExportFixture('dv_rfidreader', '{"id":1}', async (directory) => {
			const result = await inspectExport(directory)
			expect(result).toHaveLength(20)
			expect(result.find((entry) => entry.table === 'dv_rfidreader')).toMatchObject({
				count: 1,
				columns: ['id'],
				hash: expect.stringMatching(/^[a-f0-9]{64}$/)
			})
			await writeFile(path.join(directory, 'DV_DATA_LAKE', 'dv_rfidreader.jsonl'), '')
			await expect(inspectExport(directory)).rejects.toThrow('Import row count differs from export summary')
		})
	})

	it('rejects a null value for a required destination column during source preflight', async () => {
		await withExportFixture('ts_dept', '{"keyid":1,"seqno":null}', async (directory) => {
			const { preflightSqlImport } = await import('./run-isolated-sql-import')
			const column = {
				type: 'int',
				maxLength: 4,
				precision: 10,
				scale: 0,
				identity: false,
				nullable: false,
				computed: false,
				hasDefault: true
			}
			const readDestination = async (_database: string, { table }: { table: string }) => ({
				columns:
					table === 'ts_dept'
						? [
								{ ...column, name: 'keyid' },
								{ ...column, name: 'seqno' }
							]
						: [{ ...column, name: table === 'dv_rfidreader' ? 'id' : 'keyid' }],
				indexes: []
			})
			await expect(preflightSqlImport(directory, readDestination)).rejects.toThrow(
				'SQL source compatibility preflight failed: syscloud_vn_test.dbo.ts_dept'
			)
		})
	})

	it('refuses an incomplete export before inspecting any SQL destination', async () => {
		const directory = await mkdtemp(path.join(os.tmpdir(), 'fg-import-test-'))
		const marker = path.join(directory, 'INCOMPLETE')
		try {
			await writeFile(marker, 'Export incomplete\n')
			const { preflightSqlImport } = await import('./run-isolated-sql-import')
			const readDestination = jest.fn().mockRejectedValue(new Error('SQL must not be consulted'))
			await expect(preflightSqlImport(directory, readDestination)).rejects.toThrow('Export is incomplete')
			expect(readDestination).not.toHaveBeenCalled()
		} finally {
			await rm(marker, { force: true })
			await rmdir(directory)
		}
	})

	it('rejects a manifest that does not contain every permitted export table', () => {
		expect(() =>
			validateExportManifest({ tables: [{ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }] })
		).toThrow('Export must contain exactly the expected tables')
	})

	it('rejects duplicate or untrusted table identities before generating SQL', () => {
		expect(() =>
			buildBatchStatement({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader]; DROP TABLE x;--', count: 1 }, [
				{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }
			])
		).toThrow('Unsupported export table')
	})

	it('uses parameterized JSON, preserves identity and compares each supplied column', () => {
		const statement = buildBatchStatement({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }, [
			{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true },
			{ name: 'device_name', type: 'nvarchar', maxLength: 1000, precision: 0, scale: 0, identity: false },
			{ name: 'created', type: 'datetime', maxLength: 8, precision: 0, scale: 3, identity: false }
		])
		expect(statement).toContain('OPENJSON(@rows)')
		expect(statement).toContain('SET IDENTITY_INSERT [dbo].[dv_rfidreader] ON')
		expect(statement).toContain('[device_name] nvarchar(500)')
		expect(statement).toContain('EXCEPT')
		expect(statement).toContain('CONVERT(varbinary(max), target.[device_name])')
		expect(statement).toContain('[created]')
		expect(statement).not.toContain('SYNTHETIC-EPC-VALUE')
	})

	it('rejects unsupported column types rather than silently changing the data', () => {
		expect(() =>
			buildBatchStatement({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }, [
				{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true },
				{ name: 'device_name', type: 'xml', maxLength: -1, precision: 0, scale: 0, identity: false }
			])
		).toThrow('Unsupported SQL column type')
	})

	it('rejects strings and decimals that would be truncated or rounded during import', () => {
		const columns = [
			{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true },
			{ name: 'device_name', type: 'nvarchar', maxLength: 4, precision: 0, scale: 0, identity: false },
			{ name: 'quantity', type: 'numeric', maxLength: 9, precision: 5, scale: 2, identity: false }
		]
		expect(() => validateImportRows(columns, [{ id: 1, device_name: 'ABC', quantity: '1.23' }])).toThrow(
			'Import string exceeds SQL column length'
		)
		expect(() => validateImportRows(columns, [{ id: 1, device_name: 'AB', quantity: '1.234' }])).toThrow(
			'Import decimal exceeds SQL precision or scale'
		)
		expect(() => validateImportRows(columns, [{ id: 1, device_name: 'AB', quantity: '1234.00' }])).toThrow(
			'Import decimal exceeds SQL precision or scale'
		)
		expect(() => validateImportRows(columns, [{ id: 1, device_name: 'AB', quantity: '123.45' }])).not.toThrow()
	})

	it('rejects inconsistent row projections and non-scalar values', () => {
		const columns = [
			{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true },
			{ name: 'device_name', type: 'nvarchar', maxLength: 20, precision: 0, scale: 0, identity: false }
		]
		expect(() => validateImportRows(columns, [{ id: 1 }])).toThrow('Import row columns do not match')
		expect(() => validateImportRows(columns, [{ id: 1, device_name: {} }])).toThrow('Invalid import value')
	})

	it('commits verified batches and reports inserted and checked rows', async () => {
		const tx = {
			begin: jest.fn().mockResolvedValue(undefined),
			execute: jest
				.fn()
				.mockImplementation((_statement: string, rows: unknown[]) =>
					Promise.resolve({ inserted: rows.length, checked: rows.length })
				),
			commit: jest.fn().mockResolvedValue(undefined),
			rollback: jest.fn().mockResolvedValue(undefined)
		}
		const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
		async function* rows() {
			yield { id: 1 }
			yield { id: 2 }
			yield { id: 3 }
		}
		await expect(
			importTableRows({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 3 }, columns, rows(), tx, 2)
		).resolves.toEqual({ inserted: 3, checked: 3 })
		expect(tx.execute).toHaveBeenCalledTimes(2)
		expect(tx.commit).toHaveBeenCalledTimes(1)
		expect(tx.rollback).not.toHaveBeenCalled()
	})

	it('accepts a verified empty table without issuing an insert', async () => {
		const tx = {
			begin: jest.fn().mockResolvedValue(undefined),
			execute: jest.fn(),
			commit: jest.fn().mockResolvedValue(undefined),
			rollback: jest.fn().mockResolvedValue(undefined)
		}
		const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
		async function* rows(): AsyncGenerator<unknown> {}

		await expect(
			importTableRows({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 0 }, columns, rows(), tx)
		).resolves.toEqual({ inserted: 0, checked: 0 })
		expect(tx.execute).not.toHaveBeenCalled()
		expect(tx.commit).toHaveBeenCalledTimes(1)
	})

	it('rolls back a table if its row count or verification does not match', async () => {
		const tx = {
			begin: jest.fn().mockResolvedValue(undefined),
			execute: jest.fn().mockResolvedValue({ inserted: 1, checked: 1 }),
			commit: jest.fn().mockResolvedValue(undefined),
			rollback: jest.fn().mockResolvedValue(undefined)
		}
		const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
		async function* rows() {
			yield { id: 1 }
		}
		await expect(
			importTableRows({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 2 }, columns, rows(), tx, 2)
		).rejects.toThrow('Import row count differs from export summary')
		expect(tx.rollback).toHaveBeenCalledTimes(1)
		expect(tx.commit).not.toHaveBeenCalled()
	})

	it('rolls back already processed batches when a later row repeats a key', async () => {
		const tx = {
			begin: jest.fn().mockResolvedValue(undefined),
			execute: jest.fn().mockResolvedValue({ inserted: 1, checked: 1 }),
			commit: jest.fn().mockResolvedValue(undefined),
			rollback: jest.fn().mockResolvedValue(undefined)
		}
		const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
		async function* rows() {
			yield { id: 1 }
			yield { id: 1 }
		}

		await expect(
			importTableRows({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 2 }, columns, rows(), tx, 1)
		).rejects.toThrow('Invalid or duplicate import key')
		expect(tx.execute).toHaveBeenCalledTimes(1)
		expect(tx.rollback).toHaveBeenCalledTimes(1)
		expect(tx.commit).not.toHaveBeenCalled()
	})

	it('surfaces both the import failure and a failed rollback', async () => {
		const tx = {
			begin: jest.fn().mockResolvedValue(undefined),
			execute: jest.fn().mockRejectedValue(new Error('write failed')),
			commit: jest.fn().mockResolvedValue(undefined),
			rollback: jest.fn().mockRejectedValue(new Error('rollback failed'))
		}
		const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
		async function* rows() {
			yield { id: 1 }
		}

		try {
			await importTableRows({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }, columns, rows(), tx, 1)
			throw new Error('Expected the import to fail')
		} catch (error) {
			expect(error).toBeInstanceOf(AggregateError)
			expect((error as AggregateError).errors.map((item: Error) => item.message)).toEqual([
				'write failed',
				'rollback failed'
			])
		}
		expect(tx.commit).not.toHaveBeenCalled()
	})

	it('rejects truncated or changed JSONL before its table transaction commits', async () => {
		const directory = await mkdtemp(path.join(os.tmpdir(), 'fg-import-test-'))
		const file = path.join(directory, 'input.jsonl')
		try {
			await writeFile(file, '{"id":1}')
			await expect(async () => {
				for await (const _row of readJsonl(file)) void _row
			}).rejects.toThrow('JSONL file must end with a newline')
			await writeFile(file, '{"id":1}\n')
			const tx = {
				begin: jest.fn().mockResolvedValue(undefined),
				execute: jest.fn().mockResolvedValue({ inserted: 1, checked: 1 }),
				commit: jest.fn().mockResolvedValue(undefined),
				rollback: jest.fn().mockResolvedValue(undefined)
			}
			const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
			await expect(
				importTableRows(
					{ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 },
					columns,
					readJsonl(file, '0'.repeat(64)),
					tx,
					1
				)
			).rejects.toThrow('JSONL checksum changed')
			expect(tx.execute).toHaveBeenCalledTimes(1)
			expect(tx.rollback).toHaveBeenCalledTimes(1)
			expect(tx.commit).not.toHaveBeenCalled()
		} finally {
			await rm(file, { force: true })
			await rmdir(directory)
		}
	})

	it('does not merge staged rows when the source checksum changes', async () => {
		const directory = await mkdtemp(path.join(os.tmpdir(), 'fg-staged-import-test-'))
		const file = path.join(directory, 'input.jsonl')
		try {
			await writeFile(file, '{"id":1}\n')
			const tx = {
				begin: jest.fn().mockResolvedValue(undefined),
				stage: jest.fn().mockResolvedValue(undefined),
				finish: jest.fn().mockResolvedValue({ inserted: 1, checked: 1 }),
				commit: jest.fn().mockResolvedValue(undefined),
				rollback: jest.fn().mockResolvedValue(undefined)
			}
			const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
			await expect(
				importStagedTableRows(
					{ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 },
					columns,
					readJsonl(file, '0'.repeat(64)),
					tx,
					1
				)
			).rejects.toThrow('JSONL checksum changed')
			expect(tx.stage).toHaveBeenCalledTimes(1)
			expect(tx.finish).not.toHaveBeenCalled()
			expect(tx.commit).not.toHaveBeenCalled()
			expect(tx.rollback).toHaveBeenCalledTimes(1)
		} finally {
			await rm(file, { force: true })
			await rmdir(directory)
		}
	})

	it('rolls back a repeated staged import if it would insert any rows', async () => {
		const tx = {
			begin: jest.fn().mockResolvedValue(undefined),
			stage: jest.fn().mockResolvedValue(undefined),
			finish: jest.fn().mockResolvedValue({ inserted: 1, checked: 1, conflicts: 0 }),
			commit: jest.fn().mockResolvedValue(undefined),
			rollback: jest.fn().mockResolvedValue(undefined)
		}
		const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
		async function* rows() {
			yield { id: 1 }
		}

		await expect(
			importStagedTableRows({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }, columns, rows(), tx, 1, {
				expectedInserted: 0
			})
		).rejects.toThrow('Staged import verification failed')
		expect(tx.commit).not.toHaveBeenCalled()
		expect(tx.rollback).toHaveBeenCalledTimes(1)
	})

	it('rolls back a repeated staged import if the existing-data conflict count changes', async () => {
		const tx = {
			begin: jest.fn().mockResolvedValue(undefined),
			stage: jest.fn().mockResolvedValue(undefined),
			finish: jest.fn().mockResolvedValue({ inserted: 0, checked: 1, conflicts: 1 }),
			commit: jest.fn().mockResolvedValue(undefined),
			rollback: jest.fn().mockResolvedValue(undefined)
		}
		const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
		async function* rows() {
			yield { id: 1 }
		}

		await expect(
			importStagedTableRows({ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }, columns, rows(), tx, 1, {
				expectedInserted: 0,
				expectedConflicts: 0
			})
		).rejects.toThrow('Staged import verification failed')
		expect(tx.commit).not.toHaveBeenCalled()
		expect(tx.rollback).toHaveBeenCalledTimes(1)
	})

	it('streams a prepared SQL table and verifies the repeated result before committing', async () => {
		const { executePreparedSqlTable } = await import('./run-isolated-sql-import')
		const directory = await mkdtemp(path.join(os.tmpdir(), 'fg-import-test-'))
		const file = path.join(directory, 'input.jsonl')
		const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
		try {
			await writeFile(file, '{"id":1}\n')
			const { hash } = await inspectJsonl(file, 1)
			const source = { database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1, file, columns: ['id'], hash }
			const initial = {
				begin: jest.fn().mockResolvedValue(undefined),
				stage: jest.fn().mockResolvedValue(undefined),
				finish: jest.fn().mockResolvedValue({ inserted: 0, checked: 1, conflicts: 1 }),
				commit: jest.fn().mockResolvedValue(undefined),
				rollback: jest.fn().mockResolvedValue(undefined)
			}
			const result = await executePreparedSqlTable(source, columns, initial)
			expect(result).toEqual({ inserted: 0, checked: 1, conflicts: 1 })
			expect(initial.stage).toHaveBeenCalledWith([{ id: 1 }])
			expect(initial.commit).toHaveBeenCalledTimes(1)

			const repeated = {
				begin: jest.fn().mockResolvedValue(undefined),
				stage: jest.fn().mockResolvedValue(undefined),
				finish: jest.fn().mockResolvedValue({ inserted: 0, checked: 1, conflicts: 0 }),
				commit: jest.fn().mockResolvedValue(undefined),
				rollback: jest.fn().mockResolvedValue(undefined)
			}
			await expect(executePreparedSqlTable(source, columns, repeated, result)).rejects.toThrow(
				'Staged import verification failed'
			)
			expect(repeated.rollback).toHaveBeenCalledTimes(1)
			expect(repeated.commit).not.toHaveBeenCalled()
		} finally {
			await rm(file, { force: true })
			await rmdir(directory)
		}
	})

	it('connects prepared table imports to separate staged transactions for import and verification', async () => {
		const { createMssqlImportDependencies, runSqlImportWithDependencies } = await import('./run-isolated-sql-import')
		const directory = await mkdtemp(path.join(os.tmpdir(), 'fg-import-test-'))
		const file = path.join(directory, 'input.jsonl')
		try {
			await writeFile(file, '{"id":1}\n')
			const { hash } = await inspectJsonl(file, 1)
			const source = { database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1, file, columns: ['id'], hash }
			const column = {
				name: 'id',
				type: 'int',
				maxLength: 4,
				precision: 10,
				scale: 0,
				identity: true,
				nullable: false,
				computed: false,
				hasDefault: false
			}
			const transactions = [1, 0].map((inserted) => ({
				begin: jest.fn().mockResolvedValue(undefined),
				stage: jest.fn().mockResolvedValue(undefined),
				finish: jest.fn().mockResolvedValue({ inserted, checked: 1, conflicts: 0 }),
				commit: jest.fn().mockResolvedValue(undefined),
				rollback: jest.fn().mockResolvedValue(undefined)
			}))
			const close = jest.fn().mockResolvedValue(undefined)
			const connect = jest.fn().mockResolvedValue({ close })
			const makeTransaction = jest.fn().mockReturnValueOnce(transactions[0]).mockReturnValueOnce(transactions[1])
			const dependencies = createMssqlImportDependencies({
				inspectExport: async () => [source],
				connect,
				metadata: async () => ({ columns: [column], indexes: [] }),
				checkCapacity: async () => {},
				makeTransaction
			})
			const report = await runSqlImportWithDependencies(directory, dependencies)
			expect(report.tables).toEqual([
				{ database: 'finished_goods_test', table: 'dv_rfidreader', read: 1, inserted: 1, checked: 1, conflicts: 0 }
			])
			expect(connect).toHaveBeenCalledTimes(3)
			expect(close).toHaveBeenCalledTimes(3)
			expect(makeTransaction).toHaveBeenCalledTimes(2)
			for (const transaction of transactions) {
				expect(transaction.stage).toHaveBeenCalledWith([{ id: 1 }])
				expect(transaction.commit).toHaveBeenCalledTimes(1)
			}
		} finally {
			await rm(file, { force: true })
			await rmdir(directory)
		}
	})

	it('checks JSONL row count and consistent columns before starting an import', async () => {
		const directory = await mkdtemp(path.join(os.tmpdir(), 'fg-import-test-'))
		const file = path.join(directory, 'input.jsonl')
		try {
			await writeFile(file, '{"id":1,"device_name":"TEST"}\n{"id":2}\n')
			await expect(inspectJsonl(file, 2)).rejects.toThrow('Import row columns do not match')
			await writeFile(file, '{"id":1,"device_name":"TEST"}\n')
			await expect(inspectJsonl(file, 2)).rejects.toThrow('Import row count differs from export summary')
			await expect(inspectJsonl(file, 1)).resolves.toMatchObject({
				count: 1,
				columns: ['id', 'device_name'],
				hash: expect.stringMatching(/^[a-f0-9]{64}$/)
			})
		} finally {
			await rm(file, { force: true })
			await rmdir(directory)
		}
	})
})
