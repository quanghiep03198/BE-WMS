/**
 * CHẠY SAU KHI K XONG: chỉ chạy trong runner Docker test đã qua guard, sau khi Agent K hoàn tất nạp export mới.
 * Spec fail-closed: guard runtime/đích/danh tính replica set nằm trong beforeAll; guard lỗi thì mọi test fail
 * trước bất kỳ thao tác ghi nào. Chỉ ghi bản ghi match do run tạo; không chạm dữ liệu cũ.
 * Redis/SQL/queue chưa có adapter thật (chờ app factory Task 4), nên spec này chỉ phủ MongoDB.
 */
import mongoose from 'mongoose'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

import {
	BlankEpcFixture,
	BlankEpcRestoreConflictError,
	createFileJournalStore,
	createMongoArtifactPort
} from './blank-epc-fixture'
import { assertIsolatedMongoImportIdentity, assertIsolatedMongoImportTarget } from './isolated-runtime'

const MONGO_TEST_URI = 'mongodb://127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019/warehouse_test?replicaSet=fg_test'
const MATCH = 'finished_goods_epcs_match'
const journalDir = path.join(process.cwd(), 'test', 'finished-goods', '.backup', 'blank-epc')

describe('BlankEpcFixture trên MongoDB Docker test', () => {
	let connection: mongoose.Connection
	let db: mongoose.mongo.Db

	const guard = async () => {
		assertIsolatedMongoImportTarget(MONGO_TEST_URI)
		const hello = (await db.admin().command({ hello: 1 })) as {
			setName: string
			hosts: string[]
			me: string
			isWritablePrimary: boolean
		}
		assertIsolatedMongoImportIdentity(hello)
		if (db.databaseName !== 'warehouse_test') throw new Error('Unexpected MongoDB test database')
	}

	const newFixture = () =>
		new BlankEpcFixture({
			guard,
			artifacts: createMongoArtifactPort(db),
			// Không chạy worker/app trong spec này nên không có job/CDC; app factory Task 4 phải thay bằng cơ chế chờ thật.
			settle: { waitUntilSettled: async () => ({ settled: true, emitted: [] }) },
			journal: createFileJournalStore(journalDir),
			settleTimeoutMs: 30000
		})

	const buildMatch = (epc: string, index: number) => ({
		mo_no: `FGTEST${index}`,
		size_numcode: '05',
		created_at: new Date()
	})

	beforeAll(async () => {
		assertIsolatedMongoImportTarget(MONGO_TEST_URI)
		connection = await mongoose
			.createConnection(MONGO_TEST_URI, { autoIndex: false, serverSelectionTimeoutMS: 5000 })
			.asPromise()
		db = connection.db
		await guard()
	}, 30000)

	afterAll(async () => {
		if (connection) await connection.close()
	})

	it('xóa đúng match tem trắng do run tạo, phục hồi nguyên BSON rồi dọn sạch theo định danh', async () => {
		const runId = `blank-${randomUUID()}`
		const fixture = newFixture()
		const { runEpcs, blankEpcs } = await fixture.prepare(runId, {
			matchCollection: MATCH,
			matchCount: 3,
			blankCount: 2,
			buildMatch
		})

		expect(await db.collection(MATCH).countDocuments({ epc: { $in: blankEpcs } })).toBe(0)
		expect(await db.collection(MATCH).countDocuments({ epc: { $in: runEpcs } })).toBe(1)

		const report = await newFixture().restore(runId)

		expect(report).toEqual({ backedUp: 2, restored: 2, removed: 3, alreadyRemoved: 0, conflicts: 0 })
		expect(await db.collection(MATCH).countDocuments({ epc: { $in: runEpcs } })).toBe(0)
		await fixture.discardBackup(runId)
	})

	it('bản ghi trùng _id bị đổi ngoài run thì báo xung đột, không ghi đè và giữ backup', async () => {
		const runId = `blank-${randomUUID()}`
		const fixture = newFixture()
		const { blankEpcs } = await fixture.prepare(runId, {
			matchCollection: MATCH,
			matchCount: 1,
			blankCount: 1,
			buildMatch
		})
		const journal = await createFileJournalStore(journalDir).load(runId)
		if (!journal) throw new Error('Missing journal')
		const backup = journal.backups[0]
		const outsideId = mongoose.mongo.BSON.EJSON.parse(backup.ref.id, { relaxed: false }) as mongoose.Types.ObjectId
		await db.collection(MATCH).insertOne({ _id: outsideId, epc: blankEpcs[0], changed_outside: runId })

		await expect(fixture.restore(runId)).rejects.toBeInstanceOf(BlankEpcRestoreConflictError)
		expect(await db.collection(MATCH).findOne({ _id: outsideId })).toMatchObject({ changed_outside: runId })
		await expect(fixture.discardBackup(runId)).rejects.toThrow('not verified')

		await db.collection(MATCH).deleteOne({ _id: outsideId, changed_outside: runId })
		await expect(fixture.restore(runId)).resolves.toMatchObject({ conflicts: 0 })
		await fixture.discardBackup(runId)
	})
})
