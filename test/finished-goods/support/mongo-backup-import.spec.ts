import { mongo } from 'mongoose'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'

import { assertIsolatedRuntime } from './isolated-runtime'
import {
	createMongoBackupImportDependencies,
	importSelectedMongoBackup,
	openMongoBackupSource,
	readBsonDocuments,
	selectImportableMongoCollections,
	type MongoBackupCollection,
	type MongoImportDependencies,
	type MongoImportDocument,
	type MongoImportIndex
} from './mongo-backup-import'
import { assertRunnerWriteTarget } from './test-environment'

jest.mock('./test-environment', () => ({ assertRunnerWriteTarget: jest.fn() }))

const runnerGuard = jest.mocked(assertRunnerWriteTarget)
const attestedHostname = 'aaaaaaaaaaaa'
function attestRunner() {
	runnerGuard.mockReset()
	runnerGuard.mockReturnValue({ hostname: attestedHostname } as ReturnType<typeof assertRunnerWriteTarget>)
}

const selection = { moNumbers: ['MO-FAKE-1'], poNumbers: ['PO-FAKE-1'] }
const epcId = new mongo.ObjectId('000000000000000000000001')
const lineId = new mongo.ObjectId('000000000000000000000002')
const indexes: MongoImportIndex[] = [{ name: 'idx_epc', key: { epc: 1 }, unique: true }]
const idIndex: MongoImportIndex = { name: '_id_', key: { _id: 1 }, unique: true }
const provisionedIndexes: Record<MongoBackupCollection, MongoImportIndex[]> = {
	finished_goods_epcs: [idIndex, ...indexes],
	finished_goods_epcs_match: [idIndex, ...indexes],
	manufacturing_orders: [idIndex, { name: 'idx_mo', key: { mo_no: 1 }, unique: true }],
	purchase_orders: [idIndex, { name: 'po_idx', key: { po: 1 }, unique: true }],
	daily_mo_inventory_ledger: [idIndex, { name: 'idx_date_mo', key: { date: 1, mo_no: 1 }, unique: true }],
	daily_po_shipping_progress: [idIndex, { name: 'idx_date_po', key: { date: 1, po: 1 }, unique: true }]
}

async function* documents(rows: MongoImportDocument[]) {
	for (const row of rows) yield row
}

function fixture(
	rows: Partial<Record<MongoBackupCollection, MongoImportDocument[]>>,
	existing: Partial<Record<MongoBackupCollection, MongoImportDocument[]>> = {}
) {
	const stored = new Map<MongoBackupCollection, MongoImportDocument[]>()
	const catalog = new Map<MongoBackupCollection, MongoImportIndex[]>()
	for (const name of Object.keys(rows) as MongoBackupCollection[]) catalog.set(name, [...provisionedIndexes[name]])
	for (const [name, values] of Object.entries(existing)) stored.set(name as MongoBackupCollection, [...values])
	const same = (left: unknown, right: unknown) =>
		mongo.BSON.EJSON.stringify(left, { relaxed: false }) === mongo.BSON.EJSON.stringify(right, { relaxed: false })
	let writes = 0
	let removes = 0
	let guardCalls = 0
	const dependencies: MongoImportDependencies = {
		assertSafeTarget: async () => {
			guardCalls++
		},
		source: {
			collections: Object.keys(rows).map((collection) => ({
				name: collection as MongoBackupCollection,
				indexes: collection === 'finished_goods_epcs' ? indexes : [],
				options: {}
			})),
			open: (collection) => documents(rows[collection] ?? [])
		},
		destination: {
			databaseName: 'warehouse_test',
			collectionOptions: async (name) => (catalog.has(name) ? {} : undefined),
			indexes: async (name) => catalog.get(name) ?? [],
			capacity: async () => Number.MAX_SAFE_INTEGER,
			find: async (name, filter) =>
				(stored.get(name) ?? []).filter((row) =>
					Object.entries(filter).every(([key, value]) => same(row[key], value))
				),
			transaction: async (work) => {
				const before = new Map([...stored].map(([key, value]) => [key, [...value]]))
				try {
					await work({
						insert: async (name, document) => {
							writes++
							stored.set(name, [...(stored.get(name) ?? []), document])
						},
						remove: async (name, document) => {
							removes++
							const rows = stored.get(name) ?? []
							const index = rows.findIndex((row) => same(row, document))
							if (index < 0) throw new Error('Synthetic compensation target is missing')
							stored.set(name, [...rows.slice(0, index), ...rows.slice(index + 1)])
						}
					})
				} catch (error) {
					stored.clear()
					for (const [key, value] of before) stored.set(key, value)
					throw error
				}
			}
		}
	}
	return {
		dependencies,
		stored,
		catalog,
		writes: () => writes,
		removes: () => removes,
		guardCalls: () => guardCalls
	}
}
describe('Task 3: real BSON/filesystem and Mongo driver adapters with mocked I/O', () => {
	beforeAll(() => assertIsolatedRuntime())
	beforeEach(() => attestRunner())
	afterEach(() => jest.restoreAllMocks())

	function backup() {
		const directory = path.resolve('mongo-backup-import.synthetic-backup')
		const state = {
			bytes: mongo.BSON.serialize({ _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1' }),
			metadata: JSON.stringify({ collectionName: 'finished_goods_epcs', options: {}, indexes }),
			symlink: false
		}
		jest.spyOn(fs.promises, 'realpath').mockImplementation(async (file) => file.toString())
		jest.spyOn(fs.promises, 'lstat').mockImplementation(
			async (file) =>
				({
					isDirectory: () => file.toString() === directory,
					isFile: () => file.toString() !== directory,
					isSymbolicLink: () => state.symlink,
					size: file.toString().endsWith('.metadata.json') ? Buffer.byteLength(state.metadata) : state.bytes.length
				}) as Awaited<ReturnType<typeof fs.promises.lstat>>
		)
		jest.spyOn(fs.promises, 'readFile').mockImplementation(async () => Buffer.from(state.metadata))
		const stream = jest
			.spyOn(fs, 'createReadStream')
			.mockImplementation(
				() => Readable.from([state.bytes.subarray(0, 3), state.bytes.subarray(3)]) as fs.ReadStream
			)
		jest.spyOn(fs.promises, 'open').mockImplementation(
			async (file) =>
				({
					createReadStream: () => fs.createReadStream(file),
					close: async () => undefined
				}) as Awaited<ReturnType<typeof fs.promises.open>>
		)
		return { directory, state, stream }
	}

	function driver() {
		const stored: MongoImportDocument[] = []
		const catalog: MongoImportIndex[] = [...provisionedIndexes.finished_goods_epcs]
		const hello = {
			setName: 'fg_test',
			hosts: ['127.0.0.1:27017', '127.0.0.1:27018', '127.0.0.1:27019'],
			me: '127.0.0.1:27017',
			isWritablePrimary: true
		}
		const connect = jest.spyOn(mongo.MongoClient.prototype, 'connect').mockImplementation(async function (
			this: mongo.MongoClient
		) {
			return this
		})
		const close = jest.spyOn(mongo.MongoClient.prototype, 'close').mockResolvedValue()
		const host = { system: { hostname: attestedHostname } }
		const stats = { fsTotalSize: 10 * 1024 ** 3, fsUsedSize: 1024 ** 3 }
		const command = jest.spyOn(mongo.Db.prototype, 'command').mockImplementation(async (request) => {
			if ('hello' in request) return hello
			if ('hostInfo' in request) return host
			if ('dbStats' in request) return stats
			throw new Error('Unexpected synthetic Mongo command')
		})
		const listCollections = jest.spyOn(mongo.Db.prototype, 'listCollections').mockImplementation(
			() =>
				({
					toArray: async () => [{ name: 'finished_goods_epcs', options: {} }]
				}) as ReturnType<mongo.Db['listCollections']>
		)
		const listIndexes = jest.spyOn(mongo.Collection.prototype, 'listIndexes').mockImplementation(
			() =>
				({
					toArray: async () => catalog
				}) as ReturnType<mongo.Collection['listIndexes']>
		)
		const find = jest.spyOn(mongo.Collection.prototype, 'find').mockImplementation(function (
			this: mongo.Collection,
			filter
		) {
			const rows =
				this.collectionName === 'finished_goods_epcs'
					? stored.filter((row) =>
							Object.entries(filter ?? {}).every(
								([key, value]) => mongo.BSON.EJSON.stringify(row[key]) === mongo.BSON.EJSON.stringify(value)
							)
						)
					: []
			return { limit: () => ({ toArray: async () => rows }) } as unknown as ReturnType<mongo.Collection['find']>
		})
		const createIndex = jest
			.spyOn(mongo.Collection.prototype, 'createIndex')
			.mockImplementation(async (key, options) => {
				catalog.push({ ...options, key, name: options?.name } as MongoImportIndex)
				return options?.name ?? ''
			})
		const insert = jest.spyOn(mongo.Collection.prototype, 'insertOne').mockImplementation(async (row) => {
			stored.push(row)
			return { acknowledged: true, insertedId: row._id }
		})
		const deleteOne = jest.spyOn(mongo.Collection.prototype, 'deleteOne').mockImplementation(async (filter) => {
			const index = stored.findIndex(
				(row) => mongo.BSON.EJSON.stringify(row._id) === mongo.BSON.EJSON.stringify(filter?._id)
			)
			if (index >= 0) stored.splice(index, 1)
			return { acknowledged: true, deletedCount: index >= 0 ? 1 : 0 }
		})
		let before: MongoImportDocument[] = []
		const session = {
			startTransaction: jest.fn(() => {
				before = [...stored]
			}),
			commitTransaction: jest.fn(async () => undefined),
			abortTransaction: jest.fn(async () => {
				stored.splice(0, stored.length, ...before)
			}),
			endSession: jest.fn(async () => undefined),
			inTransaction: () => true
		}
		jest.spyOn(mongo.MongoClient.prototype, 'startSession').mockReturnValue(session as unknown as mongo.ClientSession)
		return {
			stored,
			catalog,
			hello,
			host,
			stats,
			deleteOne,
			connect,
			close,
			command,
			listCollections,
			listIndexes,
			find,
			createIndex,
			insert,
			session
		}
	}

	it('reads only explicitly requested BSON files and pins their checksum and metadata', async () => {
		const fake = backup()
		const original = {
			_id: epcId,
			epc: 'EPC-FAKE',
			mo_no: 'MO-FAKE-1',
			quantity: mongo.BSON.Long.fromString('9007199254740993')
		}
		fake.state.bytes = mongo.BSON.serialize(original)
		const source = await openMongoBackupSource(fake.directory, ['finished_goods_epcs'])
		const rows: MongoImportDocument[] = []
		for await (const row of source.open('finished_goods_epcs')) rows.push(row)
		expect(rows).toEqual([original])
		expect(source.collections).toEqual([{ name: 'finished_goods_epcs', indexes, options: {} }])
		expect(
			fake.stream.mock.calls.every(([file]) => file === path.join(fake.directory, 'finished_goods_epcs.bson'))
		).toBe(true)
		fake.state.bytes = mongo.BSON.serialize({ ...original, epc: 'EPC-CHANGED' })
		await expect(
			(async () => {
				for await (const row of source.open('finished_goods_epcs')) void row
			})()
		).rejects.toThrow('Mongo BSON backup checksum changed')
	})

	it('refuses symlink backup paths before opening a BSON stream', async () => {
		const fake = backup()
		fake.state.symlink = true
		await expect(openMongoBackupSource(fake.directory, ['finished_goods_epcs'])).rejects.toThrow(
			'Invalid Mongo backup path'
		)
		expect(fake.stream).not.toHaveBeenCalled()
	})

	it('detects changed backup metadata before opening the import pass', async () => {
		const fake = backup()
		const source = await openMongoBackupSource(fake.directory, ['finished_goods_epcs'])
		fake.state.metadata = JSON.stringify({
			collectionName: 'finished_goods_epcs',
			options: { validationLevel: 'strict' },
			indexes
		})
		const streamsBefore = fake.stream.mock.calls.length
		await expect(
			(async () => {
				for await (const row of source.open('finished_goods_epcs')) void row
			})()
		).rejects.toThrow('Mongo backup metadata changed')
		expect(fake.stream).toHaveBeenCalledTimes(streamsBefore)
	})

	it('rejects a caller-supplied no-op Docker guard before reading backups or connecting', async () => {
		const fake = backup()
		const db = driver()
		await expect(
			createMongoBackupImportDependencies({
				directory: fake.directory,
				collections: ['finished_goods_epcs'],
				assertDockerIdentity: async () => undefined
			} as never)
		).rejects.toThrow('Caller-supplied Docker guard is not accepted')
		expect(fake.stream).not.toHaveBeenCalled()
		expect(db.connect).not.toHaveBeenCalled()
		expect(db.insert).not.toHaveBeenCalled()
	})

	it('refuses a Mongo endpoint whose host identity differs from the host guard attestation', async () => {
		const fake = backup()
		const db = driver()
		db.host.system.hostname = 'bbbbbbbbbbbb'
		await expect(
			createMongoBackupImportDependencies({ directory: fake.directory, collections: ['finished_goods_epcs'] })
		).rejects.toThrow('Unexpected MongoDB test host identity')
		expect(db.close).toHaveBeenCalledTimes(1)
		expect(db.insert).not.toHaveBeenCalled()
	})

	it('checks the runner attestation immediately before every insert, removal and commit', async () => {
		const fake = backup()
		const db = driver()
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			const row = { _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1' }
			const order: string[] = []
			runnerGuard.mockImplementation(() => {
				order.push('guard')
				return { hostname: attestedHostname } as ReturnType<typeof assertRunnerWriteTarget>
			})
			db.insert.mockImplementation(async (value) => {
				order.push('insert')
				db.stored.push(value)
				return { acknowledged: true, insertedId: value._id }
			})
			db.deleteOne.mockImplementation(async () => {
				order.push('remove')
				db.stored.splice(0, 1)
				return { acknowledged: true, deletedCount: 1 }
			})
			db.session.commitTransaction.mockImplementation(async () => {
				order.push('commit')
			})
			await dependencies.destination.transaction(async (writer) => writer.insert('finished_goods_epcs', row))
			await dependencies.destination.transaction(async (writer) => writer.remove('finished_goods_epcs', row))
			for (const write of ['insert', 'remove']) expect(order[order.indexOf(write) - 1]).toBe('guard')
			for (const [index, entry] of order.entries()) if (entry === 'commit') expect(order[index - 1]).toBe('guard')
			expect(db.stored).toEqual([])

			runnerGuard.mockImplementation(() => {
				throw new Error('Host guard attestation is expired')
			})
			await expect(
				dependencies.destination.transaction(async (writer) => writer.insert('finished_goods_epcs', row))
			).rejects.toThrow('Host guard attestation is expired')
			expect(db.insert).toHaveBeenCalledTimes(1)
		} finally {
			attestRunner()
			await dependencies.close()
		}
	})

	it('refuses to remove a document whose destination content differs from the inserted one', async () => {
		const fake = backup()
		const db = driver()
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			const row = { _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1' }
			db.stored.push({ ...row, mo_no: 'MO-CHANGED' })
			await expect(
				dependencies.destination.transaction(async (writer) => writer.remove('finished_goods_epcs', row))
			).rejects.toThrow('Mongo compensation target changed; controller reconciliation required')
			expect(db.deleteOne).not.toHaveBeenCalled()
			expect(db.stored).toHaveLength(1)
		} finally {
			await dependencies.close()
		}
	})

	it('reads available storage for the capacity budget and fails closed without it', async () => {
		const fake = backup()
		const db = driver()
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			await expect(dependencies.destination.capacity()).resolves.toBe(9 * 1024 ** 3)
			db.stats.fsUsedSize = Number.NaN
			await expect(dependencies.destination.capacity()).rejects.toThrow('Mongo capacity is not verified')
		} finally {
			await dependencies.close()
		}
	})

	it('aborts a transaction that exceeds the document budget before the extra insert', async () => {
		const fake = backup()
		const db = driver()
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			await expect(
				dependencies.destination.transaction(async (writer) => {
					for (let index = 0; index < 1001; index++)
						await writer.insert('finished_goods_epcs', {
							_id: `budget-fixture-${index}`,
							epc: `EPC-BUDGET-${index}`,
							mo_no: 'MO-FAKE-1'
						})
				})
			).rejects.toThrow('Mongo transaction budget exceeded')
			expect(db.insert).toHaveBeenCalledTimes(1000)
			expect(db.stored).toEqual([])
			expect(db.session.abortTransaction).toHaveBeenCalledTimes(1)
			expect(db.session.commitTransaction).not.toHaveBeenCalled()
		} finally {
			await dependencies.close()
		}
	})

	it('aborts a transaction that exceeds the time budget instead of committing', async () => {
		const fake = backup()
		const db = driver()
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		let now = 1_000
		jest.spyOn(Date, 'now').mockImplementation(() => now)
		try {
			await expect(
				dependencies.destination.transaction(async (writer) => {
					await writer.insert('finished_goods_epcs', { _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1' })
					now += 30_001
				})
			).rejects.toThrow('Mongo transaction budget exceeded')
			expect(db.stored).toEqual([])
			expect(db.session.commitTransaction).not.toHaveBeenCalled()
			expect(db.session.abortTransaction).toHaveBeenCalledTimes(1)
		} finally {
			await dependencies.close()
		}
	})

	it('connects only after Docker/runtime guards and uses one session for insert, verification and commit', async () => {
		const fake = backup()
		const db = driver()
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			const report = await importSelectedMongoBackup(selection, dependencies)
			expect(report.collections.finished_goods_epcs).toMatchObject({ inserted: 1, destination: 1 })
			expect(db.insert).toHaveBeenCalledWith(
				expect.objectContaining({ _id: epcId, epc: 'EPC-FAKE' }),
				expect.objectContaining({ session: db.session })
			)
			expect(
				db.find.mock.calls.some(
					([, options]) => options?.session === (db.session as unknown as mongo.ClientSession)
				)
			).toBe(true)
			expect(db.session.commitTransaction).toHaveBeenCalledTimes(1)
			expect(db.session.abortTransaction).not.toHaveBeenCalled()
			expect(db.session.endSession).toHaveBeenCalledTimes(1)
			expect(db.createIndex).not.toHaveBeenCalled()
			expect(runnerGuard.mock.invocationCallOrder[0]).toBeLessThan(db.connect.mock.invocationCallOrder[0])
			expect(db.command).toHaveBeenCalledWith({ hello: 1 })
			expect(db.command).toHaveBeenCalledWith({ hostInfo: 1 })
		} finally {
			await dependencies.close()
		}
		expect(db.close).toHaveBeenCalledTimes(1)
	})

	it.each(['uri', 'docker', 'replica'])('blocks a wrong %s before driver mutation', async (failure) => {
		const fake = backup()
		const db = driver()
		if (failure === 'replica') db.hello.setName = 'not-the-test-replica'
		if (failure === 'docker')
			runnerGuard.mockImplementation(() => {
				throw new Error('Docker identity changed')
			})
		await expect(
			createMongoBackupImportDependencies({
				directory: fake.directory,
				collections: ['finished_goods_epcs'],
				uri: failure === 'uri' ? 'mongodb://127.0.0.1:27017/warehouse' : undefined
			})
		).rejects.toThrow()
		if (failure !== 'replica') expect(db.connect).not.toHaveBeenCalled()
		else expect(db.close).toHaveBeenCalledTimes(1)
		expect(db.insert).not.toHaveBeenCalled()
		expect(db.createIndex).not.toHaveBeenCalled()
	})

	it('aborts and ends the session on insert failure without exposing the driver error payload', async () => {
		const fake = backup()
		const db = driver()
		const beforeIndexes = [...db.catalog]
		db.insert.mockRejectedValue(new Error('Synthetic raw duplicate-key record must not escape'))
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			await expect(importSelectedMongoBackup(selection, dependencies)).rejects.toThrow('Mongo insert failed')
			expect(db.stored).toEqual([])
			expect(db.session.abortTransaction).toHaveBeenCalledTimes(1)
			expect(db.session.commitTransaction).not.toHaveBeenCalled()
			expect(db.session.endSession).toHaveBeenCalledTimes(1)
			expect(db.catalog).toEqual(beforeIndexes)
			expect(db.createIndex).not.toHaveBeenCalled()
		} finally {
			await dependencies.close()
		}
	})

	it('refuses incompatible existing collection options without creating indexes or inserting', async () => {
		const fake = backup()
		const db = driver()
		fake.state.metadata = JSON.stringify({
			collectionName: 'finished_goods_epcs',
			options: { validationLevel: 'strict' },
			indexes
		})
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			await expect(importSelectedMongoBackup(selection, dependencies)).rejects.toThrow(
				'Incompatible Mongo collection options'
			)
			expect(db.insert).not.toHaveBeenCalled()
			expect(db.createIndex).not.toHaveBeenCalled()
		} finally {
			await dependencies.close()
		}
	})

	it('rechecks the real replica identity immediately before insert and aborts when it changes', async () => {
		const fake = backup()
		const db = driver()
		db.session.startTransaction.mockImplementation(() => {
			db.hello.setName = 'changed-after-preflight'
		})
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			await expect(importSelectedMongoBackup(selection, dependencies)).rejects.toThrow(
				'Unexpected MongoDB test replica identity'
			)
			expect(db.insert).not.toHaveBeenCalled()
			expect(db.session.abortTransaction).toHaveBeenCalledTimes(1)
			expect(db.session.commitTransaction).not.toHaveBeenCalled()
			expect(db.session.endSession).toHaveBeenCalledTimes(1)
		} finally {
			await dependencies.close()
		}
	})

	it('does not retry mutations when commit fails and requires controller reconciliation', async () => {
		const fake = backup()
		const db = driver()
		db.session.commitTransaction.mockRejectedValue(new Error('Synthetic raw commit error'))
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			await expect(importSelectedMongoBackup(selection, dependencies)).rejects.toThrow(
				'Mongo commit failed; controller reconciliation required'
			)
			expect(db.insert).toHaveBeenCalledTimes(1)
			expect(db.session.commitTransaction).toHaveBeenCalledTimes(1)
			expect(db.session.endSession).toHaveBeenCalledTimes(1)
		} finally {
			await dependencies.close()
		}
	})

	it('bounds metadata round trips by checkpoints rather than one query set per streamed document', async () => {
		const fake = backup()
		const db = driver()
		const beforeIndexes = [...db.catalog]
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			await dependencies.destination.transaction(async (writer) => {
				for (let index = 0; index < 1000; index++) {
					await writer.insert('finished_goods_epcs', {
						_id: `checkpoint-fixture-${index}`,
						epc: `EPC-CHECKPOINT-${index}`,
						mo_no: 'MO-FAKE-1'
					})
				}
			})
			expect(db.stored).toHaveLength(1000)
			expect(db.insert).toHaveBeenCalledTimes(1000)
			expect(db.listIndexes.mock.calls.length).toBeLessThanOrEqual(4)
			expect(db.listCollections.mock.calls.length).toBeLessThanOrEqual(4)
			expect(db.session.commitTransaction).toHaveBeenCalledTimes(1)
			expect(db.session.abortTransaction).not.toHaveBeenCalled()
			expect(db.session.endSession).toHaveBeenCalledTimes(1)
			expect(db.catalog).toEqual(beforeIndexes)
			expect(db.createIndex).not.toHaveBeenCalled()
		} finally {
			await dependencies.close()
		}
	})

	it('detects persistent index drift at the next bounded checkpoint and rolls back preceding inserts', async () => {
		const fake = backup()
		const db = driver()
		db.insert.mockImplementation(async (row) => {
			db.stored.push(row)
			if (db.insert.mock.calls.length === 250) db.catalog.splice(0, db.catalog.length, idIndex)
			return { acknowledged: true, insertedId: row._id }
		})
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			await expect(
				dependencies.destination.transaction(async (writer) => {
					for (let index = 0; index < 501; index++) {
						await writer.insert('finished_goods_epcs', {
							_id: `drift-fixture-${index}`,
							epc: `EPC-DRIFT-${index}`,
							mo_no: 'MO-FAKE-1'
						})
					}
				})
			).rejects.toThrow('Missing Mongo import index')
			expect(db.stored).toEqual([])
			expect(db.insert.mock.calls.length).toBeLessThanOrEqual(500)
			expect(db.catalog).toEqual([idIndex])
			expect(db.createIndex).not.toHaveBeenCalled()
			expect(db.session.abortTransaction).toHaveBeenCalledTimes(1)
			expect(db.session.commitTransaction).not.toHaveBeenCalled()
			expect(db.session.endSession).toHaveBeenCalledTimes(1)
		} finally {
			await dependencies.close()
		}
	})

	it('rechecks schema before commit even when the last partial batch does not reach a checkpoint boundary', async () => {
		const fake = backup()
		const db = driver()
		const dependencies = await createMongoBackupImportDependencies({
			directory: fake.directory,
			collections: ['finished_goods_epcs']
		})
		try {
			await expect(
				dependencies.destination.transaction(async (writer) => {
					await writer.insert('finished_goods_epcs', { _id: epcId, epc: 'EPC-LAST-BATCH', mo_no: 'MO-FAKE-1' })
					db.catalog.splice(0, db.catalog.length, idIndex)
				})
			).rejects.toThrow('Missing Mongo import index')
			expect(db.stored).toEqual([])
			expect(db.catalog).toEqual([idIndex])
			expect(db.createIndex).not.toHaveBeenCalled()
			expect(db.session.abortTransaction).toHaveBeenCalledTimes(1)
			expect(db.session.commitTransaction).not.toHaveBeenCalled()
			expect(db.session.endSession).toHaveBeenCalledTimes(1)
		} finally {
			await dependencies.close()
		}
	})
})

describe('Task 3: selected Mongo backup importer (fake ports, no database)', () => {
	beforeAll(() => assertIsolatedRuntime())

	it('does not duplicate driver-owned row checkpoints in the orchestration loop', async () => {
		const rows = Array.from({ length: 10 }, (_, index) => ({ _id: `mo-${index}`, mo_no: `MO-CHECKPOINT-${index}` }))
		const fake = fixture({ manufacturing_orders: rows })
		const readIndexes = jest.fn(fake.dependencies.destination.indexes)
		const readOptions = jest.fn(fake.dependencies.destination.collectionOptions)
		fake.dependencies.destination.indexes = readIndexes
		fake.dependencies.destination.collectionOptions = readOptions
		const report = await importSelectedMongoBackup(
			{ moNumbers: rows.map((row) => row.mo_no), poNumbers: [] },
			fake.dependencies
		)
		expect(report.collections.manufacturing_orders).toMatchObject({ inserted: 10, destination: 10 })
		expect(fake.stored.get('manufacturing_orders')).toEqual(rows)
		expect(readIndexes.mock.calls.length).toBeLessThanOrEqual(3)
		expect(readOptions.mock.calls.length).toBeLessThanOrEqual(3)
		expect(fake.catalog.get('manufacturing_orders')).toEqual(provisionedIndexes.manufacturing_orders)
	})

	it('stops for schema review if a required index is missing, without creating any index or data', async () => {
		const fake = fixture({ finished_goods_epcs: [{ _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1' }] })
		fake.catalog.set('finished_goods_epcs', [idIndex])
		const beforeIndexes = [...fake.catalog]
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow(
			'Missing Mongo import index'
		)
		expect([...fake.catalog]).toEqual(beforeIndexes)
		expect(fake.stored.size).toBe(0)
		expect(fake.writes()).toBe(0)
	})

	it('stops for schema review when the collection does not exist', async () => {
		const fake = fixture({ manufacturing_orders: [{ _id: 'mo', mo_no: 'MO-FAKE-1' }] })
		fake.catalog.delete('manufacturing_orders')
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow(
			'Mongo collection schema is not proven'
		)
		expect(fake.catalog.size).toBe(0)
		expect(fake.stored.size).toBe(0)
		expect(fake.writes()).toBe(0)
	})

	it('refuses import when source collection options are not known', async () => {
		const fake = fixture({ manufacturing_orders: [{ _id: 'mo', mo_no: 'MO-FAKE-1' }] })
		delete fake.dependencies.source.collections[0].options
		const beforeIndexes = [...fake.catalog]
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow(
			'Mongo collection schema is not proven'
		)
		expect([...fake.catalog]).toEqual(beforeIndexes)
		expect(fake.writes()).toBe(0)
	})

	it('rejects schema/index drift before data insertion without repairing or deleting indexes', async () => {
		const fake = fixture({ finished_goods_epcs: [{ _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1' }] })
		fake.dependencies.destination.transaction = async (work) => {
			fake.catalog.set('finished_goods_epcs', [idIndex])
			await work({
				insert: async () => {
					throw new Error('Insertion must not be reached')
				},
				remove: async () => {
					throw new Error('Removal must not be reached')
				}
			})
		}
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow(
			'Missing Mongo import index'
		)
		expect(fake.catalog.get('finished_goods_epcs')).toEqual([idIndex])
		expect(fake.stored.size).toBe(0)
		expect(fake.writes()).toBe(0)
	})

	it('selects only approved orders and preserves BSON, references and required indexes on replay', async () => {
		const row = {
			_id: epcId,
			epc: 'EPC-FAKE-1',
			mo_no: 'MO-FAKE-1',
			po: 'PO-FAKE-1',
			assembly_line: lineId,
			size_numcode: 'S',
			color_sn: 'FAKE-COLOR',
			created_at: new Date('2026-01-01T00:00:00Z'),
			counter: mongo.BSON.Long.fromString('9007199254740993'),
			quantity: mongo.BSON.Decimal128.fromString('1.25'),
			bytes: new mongo.BSON.Binary(Buffer.from([0, 255]), 0x80)
		}
		const fake = fixture({
			finished_goods_epcs: [row, { _id: 'outside', epc: 'EPC-OTHER', mo_no: 'MO-OTHER' }],
			manufacturing_orders: [{ _id: 'mo', mo_no: 'MO-FAKE-1' }],
			purchase_orders: [{ _id: 'po', po: 'PO-FAKE-1', packing: { 'MO-FAKE-1': { S: 1 } } }]
		})
		const first = await importSelectedMongoBackup(selection, fake.dependencies)
		expect(first.collections.finished_goods_epcs).toEqual({
			source: 1,
			destination: 1,
			inserted: 1,
			matched: 0,
			missing: 0,
			conflicts: 0
		})
		expect(fake.stored.get('finished_goods_epcs')).toEqual([row])
		expect(fake.stored.get('finished_goods_epcs')?.[0].assembly_line).toEqual(lineId)
		expect(fake.stored.get('finished_goods_epcs')?.[0].counter).toBeInstanceOf(mongo.BSON.Long)
		expect(fake.catalog.get('finished_goods_epcs')).toEqual([idIndex, ...indexes])
		const writes = fake.writes()
		const second = await importSelectedMongoBackup(selection, fake.dependencies)
		expect(second.collections.finished_goods_epcs).toMatchObject({ inserted: 0, matched: 1, conflicts: 0 })
		expect(fake.writes()).toBe(writes)
		expect(fake.guardCalls()).toBeGreaterThan(writes)
		expect(first.missingPurchaseOrders).toBe(0)
		expect(JSON.stringify(first)).not.toContain('EPC-FAKE')
	})

	it.each(['_id', 'epc'])('counts a conflicting destination %s without overwriting it', async (key) => {
		const row = { _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1', color: 'BLUE' }
		const conflict = key === '_id' ? { ...row, color: 'blue' } : { ...row, _id: lineId }
		const fake = fixture({ finished_goods_epcs: [row] }, { finished_goods_epcs: [conflict] })
		const report = await importSelectedMongoBackup(selection, fake.dependencies)
		expect(report.collections.finished_goods_epcs).toMatchObject({ source: 1, inserted: 0, conflicts: 1 })
		expect(fake.writes()).toBe(0)
		expect(fake.stored.get('finished_goods_epcs')).toEqual([conflict])
	})

	it('imports non-conflicting new rows while leaving a conflicting existing row unchanged', async () => {
		const rows = [
			{ _id: 'mo-1', mo_no: 'MO-FAKE-1', color: 'BLUE' },
			{ _id: 'mo-2', mo_no: 'MO-FAKE-2', color: 'BLUE' }
		]
		const existing = { ...rows[0], color: 'RED' }
		const fake = fixture({ manufacturing_orders: rows }, { manufacturing_orders: [existing] })
		const report = await importSelectedMongoBackup(
			{ moNumbers: ['MO-FAKE-1', 'MO-FAKE-2'], poNumbers: [] },
			fake.dependencies
		)
		expect(report.collections.manufacturing_orders).toMatchObject({ source: 2, inserted: 1, conflicts: 1 })
		expect(fake.stored.get('manufacturing_orders')).toEqual([existing, rows[1]])
		const writes = fake.writes()
		const repeated = await importSelectedMongoBackup(
			{ moNumbers: ['MO-FAKE-1', 'MO-FAKE-2'], poNumbers: [] },
			fake.dependencies
		)
		expect(repeated.collections.manufacturing_orders).toMatchObject({ inserted: 0, matched: 1, conflicts: 1 })
		expect(fake.writes()).toBe(writes)
	})

	it('commits bounded chunks in separate transactions and counts only committed inserts', async () => {
		const rows = Array.from({ length: 5 }, (_, index) => ({ _id: `mo-${index}`, mo_no: `MO-CHUNK-${index}` }))
		const fake = fixture({ manufacturing_orders: rows })
		const transaction = jest.fn(fake.dependencies.destination.transaction)
		fake.dependencies.destination.transaction = transaction
		const report = await importSelectedMongoBackup(
			{ moNumbers: rows.map((row) => row.mo_no), poNumbers: [] },
			fake.dependencies,
			{ maxDocuments: 2 }
		)
		expect(transaction).toHaveBeenCalledTimes(3)
		expect(report.collections.manufacturing_orders).toMatchObject({ source: 5, inserted: 5, destination: 5 })
		expect(fake.stored.get('manufacturing_orders')).toEqual(rows)
	})

	it.each([{ maxDocuments: 1001 }, { maxBytes: 8 * 1024 * 1024 + 1 }, { maxMilliseconds: 0 }, { maxDocuments: 1.5 }])(
		'rejects a transaction budget %p that is not within the approved ceiling',
		async (budget) => {
			const fake = fixture({ manufacturing_orders: [{ _id: 'mo', mo_no: 'MO-FAKE-1' }] })
			await expect(importSelectedMongoBackup(selection, fake.dependencies, budget)).rejects.toThrow(
				'Invalid Mongo transaction budget'
			)
			expect(fake.writes()).toBe(0)
		}
	)

	it('fails before any write when available storage does not cover the estimated import', async () => {
		const fake = fixture({ manufacturing_orders: [{ _id: 'mo', mo_no: 'MO-FAKE-1' }] })
		fake.dependencies.destination.capacity = async () => 10
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow(
			'Insufficient Mongo capacity for the import budget'
		)
		expect(fake.writes()).toBe(0)
	})

	it('excludes the out-of-scope user collection and rejects unknown collection names', () => {
		expect(selectImportableMongoCollections(['manufacturing_orders', 'user', 'finished_goods_epcs'])).toEqual([
			'manufacturing_orders',
			'finished_goods_epcs'
		])
		expect(() => selectImportableMongoCollections(['manufacturing_orders', 'users'])).toThrow(
			'Unsupported or duplicate Mongo backup collection'
		)
	})

	it('keeps a referenced PO without manufacturing a missing master', async () => {
		const row = { _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1', po: 'PO-FAKE-1' }
		const fake = fixture({ finished_goods_epcs: [row], purchase_orders: [] })
		const report = await importSelectedMongoBackup(selection, fake.dependencies)
		expect(fake.stored.get('finished_goods_epcs')).toEqual([row])
		expect(fake.stored.get('purchase_orders') ?? []).toEqual([])
		expect(report.missingPurchaseOrders).toBe(1)
		expect(report.collections.purchase_orders).toMatchObject({ source: 0, missing: 1 })
	})

	it.each(['daily_mo_inventory_ledger', 'daily_po_shipping_progress'] as const)(
		'preserves the string date key and BSON timestamps required by the %s schema',
		async (collection) => {
			const timestamps = {
				created_at: new Date('2026-01-02T03:04:05Z'),
				updated_at: new Date('2026-01-02T04:05:06Z')
			}
			const row =
				collection === 'daily_mo_inventory_ledger'
					? {
							_id: epcId,
							date: '2026-01-02',
							mo_no: 'MO-FAKE-1',
							size_ledger: { S: { stocked_in_qty: 1, total_recall_tx: 0, total_return_tx: 0 } },
							transaction_history: {},
							...timestamps
						}
					: {
							_id: epcId,
							date: '2026-01-02',
							po: 'PO-FAKE-1',
							shipping_progress: { 'MO-FAKE-1': { S: 1 } },
							transaction_history: {},
							...timestamps
						}
			const fake = fixture({ [collection]: [row] })
			const report = await importSelectedMongoBackup(selection, fake.dependencies)
			expect(report.collections[collection]).toMatchObject({ source: 1, inserted: 1, destination: 1 })
			expect(fake.stored.get(collection)).toEqual([row])
			expect(fake.stored.get(collection)?.[0].date).toBe('2026-01-02')
			expect(fake.stored.get(collection)?.[0].created_at).toBeInstanceOf(Date)
			expect(fake.stored.get(collection)?.[0].updated_at).toEqual(timestamps.updated_at)
			const writes = fake.writes()
			await expect(importSelectedMongoBackup(selection, fake.dependencies)).resolves.toMatchObject({
				collections: { [collection]: { inserted: 0, matched: 1 } }
			})
			expect(fake.writes()).toBe(writes)
		}
	)

	it.each(['daily_mo_inventory_ledger', 'daily_po_shipping_progress'] as const)(
		'counts a conflicting compound date/order key in %s without overwriting',
		async (collection) => {
			const order = collection === 'daily_mo_inventory_ledger' ? { mo_no: 'MO-FAKE-1' } : { po: 'PO-FAKE-1' }
			const row = { _id: epcId, date: '2026-01-02', ...order, transaction_history: {} }
			const existing = { ...row, _id: lineId }
			const fake = fixture({ [collection]: [row] }, { [collection]: [existing] })
			const report = await importSelectedMongoBackup(selection, fake.dependencies)
			expect(report.collections[collection]).toMatchObject({ inserted: 0, conflicts: 1 })
			expect(fake.stored.get(collection)).toEqual([existing])
			expect(fake.writes()).toBe(0)
		}
	)

	it.each(['daily_mo_inventory_ledger', 'daily_po_shipping_progress'] as const)(
		'fails closed instead of coercing a BSON Date key that contradicts the %s string schema',
		async (collection) => {
			const order = collection === 'daily_mo_inventory_ledger' ? { mo_no: 'MO-FAKE-1' } : { po: 'PO-FAKE-1' }
			const date = new Date('2026-01-02T00:00:00Z')
			const row = { _id: epcId, date, ...order, transaction_history: {} }
			const fake = fixture({ [collection]: [row] })
			await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow(
				'Invalid Mongo backup key'
			)
			expect(row.date).toEqual(date)
			expect(fake.stored.get(collection) ?? []).toEqual([])
			expect(fake.writes()).toBe(0)
		}
	)

	it('reports a selected MO missing its master without creating a replacement', async () => {
		const fake = fixture({
			finished_goods_epcs_match: [{ _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1' }]
		})
		const report = await importSelectedMongoBackup(selection, fake.dependencies)
		expect(report.collections.manufacturing_orders).toMatchObject({ source: 0, destination: 0, missing: 1 })
		expect(fake.stored.get('manufacturing_orders') ?? []).toEqual([])
	})

	it('limits master counts to source documents and reports uncovered selections only as missing', async () => {
		const source = { _id: 'mo-1', mo_no: 'MO-FAKE-1' }
		const outside = [
			{ _id: 'other-a', mo_no: 'MO-FAKE-2' },
			{ _id: 'other-b', mo_no: 'MO-FAKE-2' }
		]
		const fake = fixture({ manufacturing_orders: [source] }, { manufacturing_orders: outside })
		const report = await importSelectedMongoBackup(
			{ moNumbers: ['MO-FAKE-1', 'MO-FAKE-2'], poNumbers: [] },
			fake.dependencies
		)
		expect(report.collections.manufacturing_orders).toEqual({
			source: 1,
			destination: 1,
			inserted: 1,
			matched: 0,
			missing: 1,
			conflicts: 0
		})
		expect(fake.stored.get('manufacturing_orders')).toEqual([...outside, source])
	})

	it('does not query master collections that are not part of the backup source', async () => {
		const fake = fixture({
			finished_goods_epcs: [{ _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1', po: 'PO-FAKE-1' }]
		})
		const find = jest.fn(fake.dependencies.destination.find)
		fake.dependencies.destination.find = find
		const report = await importSelectedMongoBackup(selection, fake.dependencies)
		expect(find.mock.calls.map(([name]) => name)).not.toEqual(
			expect.arrayContaining([expect.stringMatching(/^(manufacturing|purchase)_orders$/)])
		)
		expect(report.collections.manufacturing_orders).toMatchObject({ source: 0, destination: 0, missing: 1 })
		expect(report.missingPurchaseOrders).toBe(1)
	})

	it('pins the approved selection before awaiting an external guard', async () => {
		const approved = { moNumbers: ['MO-FAKE-1'], poNumbers: [] }
		const fake = fixture({
			manufacturing_orders: [
				{ _id: 'approved', mo_no: 'MO-FAKE-1' },
				{ _id: 'unapproved', mo_no: 'MO-OTHER' }
			]
		})
		fake.dependencies.assertSafeTarget = async () => {
			approved.moNumbers[0] = 'MO-OTHER'
		}
		await importSelectedMongoBackup(approved, fake.dependencies)
		expect(fake.stored.get('manufacturing_orders')).toEqual([{ _id: 'approved', mo_no: 'MO-FAKE-1' }])
	})

	it.each([
		{ _id: epcId, epc: { $ne: '' }, mo_no: 'MO-FAKE-1' },
		{ _id: { $ne: null }, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1' }
	])('rejects operator objects in import keys before querying destination data', async (row) => {
		const fake = fixture({ finished_goods_epcs: [row] })
		const find = jest.fn(fake.dependencies.destination.find)
		fake.dependencies.destination.find = find
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow('Invalid Mongo backup key')
		expect(find).not.toHaveBeenCalled()
		expect(fake.writes()).toBe(0)
	})

	it('rejects TTL index metadata because importing must not expire existing data', async () => {
		const fake = fixture({ finished_goods_epcs: [] })
		fake.dependencies.source.collections[0].indexes = [
			{ name: 'unapproved_ttl', key: { expiresAt: 1 }, expireAfterSeconds: 0 }
		]
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow(
			'Unapproved Mongo TTL index'
		)
		expect(fake.writes()).toBe(0)
	})

	it.each(['database', 'guard'])('blocks an unsafe %s before opening a backup or writing', async (failure) => {
		const fake = fixture({ finished_goods_epcs: [] })
		const open = jest.fn(fake.dependencies.source.open)
		fake.dependencies.source.open = open
		if (failure === 'database') fake.dependencies.destination.databaseName = 'warehouse'
		else
			fake.dependencies.assertSafeTarget = async () => {
				throw new Error('Unsafe Docker identity')
			}
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow()
		expect(open).not.toHaveBeenCalled()
		expect(fake.writes()).toBe(0)
	})

	it('rechecks the guard before mutation if safety changes after preflight', async () => {
		const fake = fixture({ manufacturing_orders: [{ _id: 'mo', mo_no: 'MO-FAKE-1' }] })
		fake.catalog.set('manufacturing_orders', provisionedIndexes.manufacturing_orders)
		let changed = false
		fake.dependencies.destination.transaction = async (work) => {
			changed = true
			await work({
				insert: async () => {
					throw new Error('Insert must not be reached')
				},
				remove: async () => {
					throw new Error('Removal must not be reached')
				}
			})
		}
		fake.dependencies.assertSafeTarget = async () => {
			if (changed) throw new Error('Target changed')
		}
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow('Target changed')
		expect(fake.writes()).toBe(0)
	})

	it('rejects incompatible existing index metadata without changing it', async () => {
		const fake = fixture({ finished_goods_epcs: [{ _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1' }] })
		const incompatible = [{ ...indexes[0], unique: false }]
		fake.catalog.set('finished_goods_epcs', incompatible)
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow('Incompatible Mongo index')
		expect(fake.catalog.get('finished_goods_epcs')).toEqual(incompatible)
		expect(fake.writes()).toBe(0)
	})

	it('rejects duplicate source keys instead of silently deduplicating', async () => {
		const row = { _id: epcId, epc: 'EPC-FAKE', mo_no: 'MO-FAKE-1' }
		const fake = fixture({ finished_goods_epcs: [row, { ...row, _id: lineId }] })
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow(
			'Duplicate Mongo backup key'
		)
		expect(fake.writes()).toBe(0)
	})

	it.each([
		{ finished_goods_epcs: [{ _id: 'e', mo_no: 'MO-FAKE-1', po: 'PO-OTHER' }] },
		{ purchase_orders: [{ _id: 'p', po: 'PO-FAKE-1', packing: { 'MO-OTHER': { S: 1 } } }] }
	])('fails closed on a selected document crossing the approved scope', async (rows) => {
		const fake = fixture(rows)
		await expect(importSelectedMongoBackup(selection, fake.dependencies)).rejects.toThrow(
			'Mongo selection crosses approved scope'
		)
		expect(fake.writes()).toBe(0)
	})

	it('detects changed source content after earlier chunks committed and compensates exactly those inserts', async () => {
		const rows = [
			{ _id: 'mo', mo_no: 'MO-FAKE-1', color: 'BLUE' },
			{ _id: 'mo2', mo_no: 'MO-FAKE-2', color: 'BLUE' },
			{ _id: 'mo3', mo_no: 'MO-FAKE-3', color: 'BLUE' }
		]
		const unrelated = { _id: 'existing', mo_no: 'MO-UNRELATED' }
		const fake = fixture({ manufacturing_orders: rows }, { manufacturing_orders: [unrelated] })
		let opens = 0
		fake.dependencies.source.open = () =>
			documents(++opens === 1 ? rows : [rows[0], rows[1], { ...rows[2], color: 'blue' }])
		const beforeIndexes = [...fake.catalog]
		await expect(
			importSelectedMongoBackup(
				{ ...selection, moNumbers: ['MO-FAKE-1', 'MO-FAKE-2', 'MO-FAKE-3'] },
				fake.dependencies,
				{ maxDocuments: 1 }
			)
		).rejects.toThrow('Mongo backup changed')
		expect(fake.stored.get('manufacturing_orders')).toEqual([unrelated])
		expect([...fake.catalog]).toEqual(beforeIndexes)
		expect(fake.writes()).toBe(2)
		expect(fake.removes()).toBe(2)
	})

	it('requires controller reconciliation when compensation of committed chunks fails', async () => {
		const rows = [
			{ _id: 'mo', mo_no: 'MO-FAKE-1' },
			{ _id: 'mo2', mo_no: 'MO-FAKE-2' }
		]
		const fake = fixture({ manufacturing_orders: rows })
		let opens = 0
		fake.dependencies.source.open = () => documents(++opens === 1 ? rows : [rows[0], { ...rows[1], color: 'x' }])
		const transaction = fake.dependencies.destination.transaction
		fake.dependencies.destination.transaction = (work) =>
			transaction((writer) =>
				work({
					...writer,
					remove: async () => {
						throw new Error('Synthetic compensation failure')
					}
				})
			)
		await expect(
			importSelectedMongoBackup({ ...selection, moNumbers: ['MO-FAKE-1', 'MO-FAKE-2'] }, fake.dependencies, {
				maxDocuments: 1
			})
		).rejects.toThrow('Mongo import compensation failed; controller reconciliation required')
		expect(fake.stored.get('manufacturing_orders')).toEqual([rows[0]])
	})

	it('fails closed when no reviewed source and destination adapters were supplied', async () => {
		await expect(importSelectedMongoBackup(selection)).rejects.toThrow('Reviewed Mongo import adapters are required')
	})

	it('decodes streaming BSON across chunk boundaries without losing BSON types', async () => {
		const original = { _id: epcId, n: new mongo.BSON.Int32(7), long: mongo.BSON.Long.fromString('9007199254740993') }
		const bytes = Buffer.concat([mongo.BSON.serialize(original), mongo.BSON.serialize({ _id: lineId })])
		async function* chunks() {
			for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3)
		}
		const result: MongoImportDocument[] = []
		for await (const document of readBsonDocuments(chunks())) result.push(document)
		expect(result).toHaveLength(2)
		expect(result[0]._id).toEqual(epcId)
		expect(result[0].n).toBeInstanceOf(mongo.BSON.Int32)
		expect(result[0].long).toBeInstanceOf(mongo.BSON.Long)
		expect(result[1]._id).toEqual(lineId)
	})

	it.each([Buffer.from([9, 0, 0]), Buffer.from([255, 255, 255, 127]), Buffer.from([5, 0, 0, 0])])(
		'rejects truncated or oversized BSON without printing document contents',
		async (bytes) => {
			async function consume() {
				for await (const document of readBsonDocuments(
					(async function* () {
						yield bytes
					})()
				))
					void document
			}
			await expect(consume()).rejects.toThrow('Invalid BSON backup')
		}
	)
})
