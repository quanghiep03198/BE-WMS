import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { assertIsolatedRuntime } from './isolated-runtime'
import { buildBatchStatement, importStagedTableRows, importTableRows, readJsonl } from './sql-jsonl-import'
import type { TestSqlConnection } from './sql-jsonl-mssql'

// Every statement goes through the opaque guarded connection handle; no raw pool or request is used.
describe('isolated SQL JSONL adapter', () => {
	let pool: TestSqlConnection | undefined

	afterAll(async () => {
		if (pool) await pool.close()
	})

	it('inserts, rechecks, rejects a conflicting row and rolls back a synthetic identity', async () => {
		assertIsolatedRuntime()
		const { connectTestSql, countTestSqlRowsByKey, MssqlImportTransaction } = await import('./sql-jsonl-mssql')
		pool = await connectTestSql('finished_goods_test')
		const table = { database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }
		const columns = [
			{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true },
			{ name: 'device_name', type: 'nvarchar', maxLength: 1000, precision: 0, scale: 0, identity: false },
			{ name: 'isactive', type: 'char', maxLength: 1, precision: 0, scale: 0, identity: false },
			{ name: 'created', type: 'datetime', maxLength: 8, precision: 23, scale: 3, identity: false }
		]
		const statement = buildBatchStatement(table, columns)
		const rows = [
			{ id: -2147483648, device_name: 'SYNTHETIC-TEST', isactive: 'Y', created: '2020-01-02T03:04:05.000' }
		]
		if ((await countTestSqlRowsByKey(pool, table, [-2147483648])) !== 0)
			throw new Error('Synthetic key is already in use')
		const transaction = new MssqlImportTransaction(pool, table, columns)
		await transaction.begin()
		try {
			await expect(transaction.execute('SELECT 1', rows)).rejects.toThrow('Unapproved SQL import statement')
			await expect(transaction.execute(statement, rows)).resolves.toEqual({ inserted: 1, checked: 1 })
			await expect(transaction.execute(statement, rows)).resolves.toEqual({ inserted: 0, checked: 1 })
			await expect(transaction.execute(statement, [{ ...rows[0], device_name: 'synthetic-test' }])).rejects.toThrow(
				'Existing data conflicts with import'
			)
		} finally {
			await transaction.rollback()
		}
		async function* repeatedRows() {
			yield rows[0]
			yield rows[0]
		}
		const duplicateTransaction = new MssqlImportTransaction(pool, table, columns)
		await expect(
			importTableRows({ ...table, count: 2 }, columns, repeatedRows(), duplicateTransaction, 1)
		).rejects.toThrow('Invalid or duplicate import key')
		const directory = await mkdtemp(path.join(process.cwd(), 'fg-sql-import-'))
		const file = path.join(directory, 'input.jsonl')
		try {
			await writeFile(file, `${JSON.stringify(rows[0])}\n`)
			const checksumTransaction = new MssqlImportTransaction(pool, table, columns)
			await expect(
				importTableRows(table, columns, readJsonl(file, '0'.repeat(64)), checksumTransaction, 1)
			).rejects.toThrow('JSONL checksum changed')
		} finally {
			await rm(file, { force: true })
			await rmdir(directory)
		}
		await expect(countTestSqlRowsByKey(pool, table, [-2147483648])).resolves.toBe(0)
	})

	it('rejects duplicate existing keys even if their projected values match', async () => {
		assertIsolatedRuntime()
		const { connectTestSql, evaluateImportStatementOnSyntheticTarget } = await import('./sql-jsonl-mssql')
		const connection = await connectTestSql('finished_goods_test')
		try {
			const table = { database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }
			const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: false }]
			await expect(
				evaluateImportStatementOnSyntheticTarget(
					connection,
					table,
					columns,
					'batch',
					[{ id: 1 }, { id: 1 }],
					[{ id: 1 }]
				)
			).rejects.toThrow('Duplicate existing import key')
		} finally {
			await connection.close()
		}
	})

	it('reads destination column metadata from the verified SQL database', async () => {
		assertIsolatedRuntime()
		const { connectTestSql, loadTestSqlMetadata } = await import('./sql-jsonl-mssql')
		const connection = await connectTestSql('finished_goods_test')
		try {
			const table = {
				database: 'DV_DATA_LAKE',
				table: 'dv_rfidreader',
				count: 1
			}
			await expect(
				loadTestSqlMetadata(connection, { database: 'wuerp_vnrd', table: 'ta_brand', count: 1 })
			).rejects.toThrow('Import table does not belong to the test database')
			const metadata = await loadTestSqlMetadata(connection, table)
			expect(metadata.columns).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ name: 'id', type: 'int', identity: true, nullable: false }),
					expect.objectContaining({ name: 'isactive', type: 'char', hasDefault: true, computed: false }),
					expect.objectContaining({ name: 'device_name', type: 'nvarchar', maxLength: 1000, nullable: true })
				])
			)
			expect(metadata.indexes).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						name: 'PK_dv_rfidreader_keyid',
						column: 'id',
						primary: true,
						unique: true,
						disabled: false,
						keyOrdinal: 1
					}),
					expect.objectContaining({ name: 'IX_rfidreader_device', column: 'device_name', keyOrdinal: 1 })
				])
			)
		} finally {
			await connection.close()
		}
	})

	it('counts existing destination rows that differ from the export as conflicts without overwriting them', async () => {
		assertIsolatedRuntime()
		const { connectTestSql, evaluateImportStatementOnSyntheticTarget } = await import('./sql-jsonl-mssql')
		const connection = await connectTestSql('finished_goods_test')
		try {
			const table = { database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 2 }
			const columns = [
				{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: false },
				{ name: 'device_name', type: 'nvarchar', maxLength: 1000, precision: 0, scale: 0, identity: false }
			]
			const { result, target } = await evaluateImportStatementOnSyntheticTarget(
				connection,
				table,
				columns,
				'staged',
				[
					{ id: 1, device_name: 'EXISTING' },
					{ id: 3, device_name: 'UNRELATED' }
				],
				[
					{ id: 1, device_name: 'CHANGED' },
					{ id: 2, device_name: 'NEW' }
				]
			)
			expect(result).toEqual([{ inserted: 1, checked: 2, conflicts: 1 }])
			expect(target).toEqual([
				{ id: 1, device_name: 'EXISTING' },
				{ id: 2, device_name: 'NEW' },
				{ id: 3, device_name: 'UNRELATED' }
			])
		} finally {
			await connection.close()
		}
	})

	it('stages multiple batches and merges them together within a rollbackable transaction', async () => {
		assertIsolatedRuntime()
		const { connectTestSql, countTestSqlRowsByKey, MssqlStagedImportTransaction } = await import('./sql-jsonl-mssql')
		const connection = await connectTestSql('finished_goods_test')
		const table = { database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 2 }
		const columns = [
			{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true },
			{ name: 'device_name', type: 'nvarchar', maxLength: 1000, precision: 0, scale: 0, identity: false },
			{ name: 'isactive', type: 'char', maxLength: 1, precision: 0, scale: 0, identity: false },
			{ name: 'created', type: 'datetime', maxLength: 8, precision: 23, scale: 3, identity: false }
		]
		const rows = [
			{ id: -2147483648, device_name: 'SYNTHETIC-ONE', isactive: 'Y', created: '2020-01-02T03:04:05.000' },
			{ id: -2147483647, device_name: 'SYNTHETIC-TWO', isactive: 'Y', created: '2020-01-02T03:04:05.000' }
		]
		try {
			if ((await countTestSqlRowsByKey(connection, table, [-2147483648, -2147483647])) !== 0)
				throw new Error('Synthetic keys are already in use')
			const transaction = new MssqlStagedImportTransaction(connection, table, columns)
			await transaction.begin()
			try {
				await transaction.stage([rows[0]])
				await transaction.stage([rows[1]])
				await expect(transaction.finish()).resolves.toEqual({
					inserted: 2,
					checked: 2,
					conflicts: 0
				})
			} finally {
				await transaction.rollback()
			}
			const duplicateConnection = await connectTestSql('finished_goods_test')
			const duplicate = new MssqlStagedImportTransaction(duplicateConnection, table, columns)
			let duplicateBegan = false
			try {
				await duplicate.begin()
				duplicateBegan = true
				await duplicate.stage([rows[0]])
				await duplicate.stage([rows[0]])
				await expect(duplicate.finish()).rejects.toThrow('Invalid or duplicate import key')
			} finally {
				if (duplicateBegan) await duplicate.rollback()
				else await duplicateConnection.close()
			}
			const verification = await connectTestSql('finished_goods_test')
			try {
				await expect(countTestSqlRowsByKey(verification, table, [-2147483648, -2147483647])).resolves.toBe(0)
			} finally {
				await verification.close()
			}
		} finally {
			await connection.close()
		}
	})

	it('rolls back staged SQL rows when the JSONL checksum does not match', async () => {
		assertIsolatedRuntime()
		const { connectTestSql, countTestSqlRowsByKey, MssqlStagedImportTransaction } = await import('./sql-jsonl-mssql')
		const connection = await connectTestSql('finished_goods_test')
		const table = { database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }
		const columns = [
			{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true },
			{ name: 'device_name', type: 'nvarchar', maxLength: 1000, precision: 0, scale: 0, identity: false },
			{ name: 'isactive', type: 'char', maxLength: 1, precision: 0, scale: 0, identity: false },
			{ name: 'created', type: 'datetime', maxLength: 8, precision: 23, scale: 3, identity: false }
		]
		const directory = await mkdtemp(path.join(process.cwd(), 'fg-staged-sql-test-'))
		const file = path.join(directory, 'input.jsonl')
		try {
			if ((await countTestSqlRowsByKey(connection, table, [-2147483648])) !== 0)
				throw new Error('Synthetic key is already in use')
			await writeFile(
				file,
				`${JSON.stringify({
					id: -2147483648,
					device_name: 'SYNTHETIC',
					isactive: 'Y',
					created: '2020-01-02T03:04:05.000'
				})}\n`
			)
			const transaction = new MssqlStagedImportTransaction(connection, table, columns)
			await expect(
				importStagedTableRows(table, columns, readJsonl(file, '0'.repeat(64)), transaction, 1)
			).rejects.toThrow('JSONL checksum changed')
			const verification = await connectTestSql('finished_goods_test')
			try {
				await expect(countTestSqlRowsByKey(verification, table, [-2147483648])).resolves.toBe(0)
			} finally {
				await verification.close()
			}
		} finally {
			await connection.close()
			await rm(file, { force: true })
			await rmdir(directory)
		}
	})

	it('rolls back a repeated staged import that unexpectedly inserts a synthetic row', async () => {
		assertIsolatedRuntime()
		const { connectTestSql, countTestSqlRowsByKey, MssqlStagedImportTransaction } = await import('./sql-jsonl-mssql')
		const connection = await connectTestSql('finished_goods_test')
		const table = { database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 1 }
		const columns = [
			{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true },
			{ name: 'device_name', type: 'nvarchar', maxLength: 1000, precision: 0, scale: 0, identity: false },
			{ name: 'isactive', type: 'char', maxLength: 1, precision: 0, scale: 0, identity: false },
			{ name: 'created', type: 'datetime', maxLength: 8, precision: 23, scale: 3, identity: false }
		]
		async function* rows() {
			yield { id: -2147483648, device_name: 'SYNTHETIC', isactive: 'Y', created: '2020-01-02T03:04:05.000' }
		}
		try {
			if ((await countTestSqlRowsByKey(connection, table, [-2147483648])) !== 0)
				throw new Error('Synthetic key is already in use')
			const transaction = new MssqlStagedImportTransaction(connection, table, columns)
			const rollbackOnly = {
				begin: () => transaction.begin(),
				stage: (batch: unknown[]) => transaction.stage(batch),
				finish: () => transaction.finish(),
				commit: () => transaction.rollback(),
				rollback: () => transaction.rollback()
			}
			await expect(
				importStagedTableRows(table, columns, rows(), rollbackOnly, 1, { expectedInserted: 0 })
			).rejects.toThrow('Staged import verification failed')
			const verification = await connectTestSql('finished_goods_test')
			try {
				await expect(countTestSqlRowsByKey(verification, table, [-2147483648])).resolves.toBe(0)
			} finally {
				await verification.close()
			}
		} finally {
			await connection.close()
		}
	})

	it('closes the SQL session after committing an empty staged import', async () => {
		assertIsolatedRuntime()
		const { connectTestSql, MssqlStagedImportTransaction } = await import('./sql-jsonl-mssql')
		const connection = await connectTestSql('finished_goods_test')
		const table = { database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 0 }
		const columns = [{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
		try {
			const transaction = new MssqlStagedImportTransaction(connection, table, columns)
			await transaction.begin()
			await expect(transaction.finish()).resolves.toEqual({ inserted: 0, checked: 0, conflicts: 0 })
			await transaction.commit()
			expect(connection.connected).toBe(false)
		} finally {
			await connection.close()
		}
	})
})
