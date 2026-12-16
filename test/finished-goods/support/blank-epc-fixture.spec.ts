import mongoose from 'mongoose'
import fs from 'node:fs'
import path from 'node:path'

import {
	ArtifactPort,
	ArtifactRef,
	BlankEpcFixture,
	BlankEpcJournal,
	BlankEpcRestoreBlockedError,
	BlankEpcRestoreConflictError,
	createFileJournalStore,
	createMongoArtifactPort,
	JournalStore,
	mongoRef,
	SettlePort
} from './blank-epc-fixture'

const { EJSON } = mongoose.mongo.BSON
const MATCH = 'finished_goods_epcs_match'
const EPCS = 'finished_goods_epcs'

const key = (ref: ArtifactRef) => `${ref.store}|${ref.container}|${ref.id}`

class FakeArtifacts implements ArtifactPort {
	readonly data = new Map<string, string>()
	readonly writes: string[] = []
	failDeleteAfter = Infinity

	async read(ref: ArtifactRef) {
		return this.data.get(key(ref)) ?? null
	}
	async insertExact(ref: ArtifactRef, snapshot: string) {
		if (this.data.has(key(ref))) throw new Error('duplicate key')
		this.writes.push(`insert:${key(ref)}`)
		this.data.set(key(ref), snapshot)
	}
	async deleteExact(ref: ArtifactRef, expected: string) {
		if (this.writes.filter((entry) => entry.startsWith('delete')).length >= this.failDeleteAfter)
			throw new Error('simulated crash')
		if (this.data.get(key(ref)) !== expected) return false
		this.writes.push(`delete:${key(ref)}`)
		this.data.delete(key(ref))
		return true
	}
	put(ref: ArtifactRef, doc: Record<string, unknown>) {
		this.data.set(key(ref), EJSON.stringify(doc, { relaxed: false }))
	}
}

class MemoryJournal implements JournalStore {
	readonly saved = new Map<string, string>()
	failOnPhase?: BlankEpcJournal['phase']
	async load(runId: string) {
		const raw = this.saved.get(runId)
		return raw ? (JSON.parse(raw) as BlankEpcJournal) : null
	}
	async save(journal: BlankEpcJournal) {
		if (journal.phase === this.failOnPhase) throw new Error('simulated crash while saving journal')
		this.saved.set(journal.runId, JSON.stringify(journal))
	}
	async remove(runId: string) {
		this.saved.delete(runId)
	}
}

const must = <T>(value: T | null): T => {
	if (value === null) throw new Error('Missing test value')
	return value
}

const settled = (emitted: ArtifactRef[] = []) => ({ settled: true, emitted })

function setup(overrides: { guard?: () => Promise<void>; settle?: SettlePort['waitUntilSettled'] } = {}) {
	const artifacts = new FakeArtifacts()
	const journal = new MemoryJournal()
	const guard = jest.fn(overrides.guard ?? (async () => undefined))
	const settle: SettlePort = { waitUntilSettled: jest.fn(overrides.settle ?? (async () => settled())) }
	const make = () => new BlankEpcFixture({ guard, artifacts, settle, journal, settleTimeoutMs: 1000 })
	return { artifacts, journal, guard, settle, fixture: make(), make }
}

const buildMatch = (epc: string, index: number) => ({
	epc,
	mo_no: `RUNMO${index}`,
	qty: mongoose.mongo.Long.fromNumber(1),
	price: mongoose.Types.Decimal128.fromString('1.10'),
	created_at: new Date(Date.UTC(2026, 0, 1))
})

const prepareInput = { matchCollection: MATCH, matchCount: 3, blankCount: 2, buildMatch }

describe('BlankEpcFixture', () => {
	it('tạo match/EPC mới theo runId, sao lưu bền trước khi xóa và chỉ xóa match tem trắng được chọn', async () => {
		const { fixture, artifacts, journal } = setup()

		const result = await fixture.prepare('run-0001', prepareInput)

		expect(result.runEpcs).toHaveLength(3)
		expect(new Set(result.runEpcs).size).toBe(3)
		result.runEpcs.forEach((epc) => expect(epc).toMatch(/^3034(?!29)[0-9A-F]{20}$/))
		expect(result.blankEpcs).toEqual(result.runEpcs.slice(0, 2))
		const saved = await journal.load('run-0001')
		expect(saved?.phase).toBe('deleted')
		expect(saved?.backups).toHaveLength(2)
		expect(artifacts.writes.filter((entry) => entry.startsWith('delete'))).toHaveLength(2)
		expect(artifacts.data.size).toBe(1)
		expect([...artifacts.data.values()][0]).toContain(result.runEpcs[2])
	})

	it('EPC sinh theo runId khác nhau giữa các run và không trùng tiền tố bị loại 303429', async () => {
		const first = await setup().fixture.prepare('run-aaaa', { ...prepareInput, matchCount: 50, blankCount: 0 })
		const second = await setup().fixture.prepare('run-bbbb', { ...prepareInput, matchCount: 50, blankCount: 0 })

		expect(first.runEpcs.some((epc) => second.runEpcs.includes(epc))).toBe(false)
		expect([...first.runEpcs, ...second.runEpcs].some((epc) => epc.startsWith('303429'))).toBe(false)
	})

	it('không cho dùng lại runId đã có nhật ký', async () => {
		const { fixture } = setup()
		await fixture.prepare('run-0002', prepareInput)

		await expect(fixture.prepare('run-0002', prepareInput)).rejects.toThrow('already has a journal')
	})

	it('từ chối runId không hợp lệ trước khi ghi', async () => {
		const { fixture, artifacts, journal } = setup()

		await expect(fixture.prepare('../x', prepareInput)).rejects.toThrow('Invalid runId')
		expect(artifacts.writes).toEqual([])
		expect(journal.saved.size).toBe(0)
	})

	it('guard đích test từ chối thì không ghi DB và không ghi nhật ký', async () => {
		const { fixture, artifacts, journal } = setup({
			guard: async () => {
				throw new Error('Unapproved MongoDB import target')
			}
		})

		await expect(fixture.prepare('run-0003', prepareInput)).rejects.toThrow('Unapproved MongoDB import target')
		expect(artifacts.writes).toEqual([])
		expect(journal.saved.size).toBe(0)
	})

	it('guard được gọi lại trước bước xóa: guard đổi kết quả giữa chừng thì không xóa', async () => {
		let calls = 0
		const { fixture, artifacts } = setup({
			guard: async () => {
				calls += 1
				if (calls > 1) throw new Error('guard changed')
			}
		})

		await expect(fixture.prepare('run-0004', prepareInput)).rejects.toThrow('guard changed')
		expect(artifacts.writes.some((entry) => entry.startsWith('delete'))).toBe(false)
	})

	it('guard từ chối khi phục hồi thì không ghi gì', async () => {
		let allow = true
		const { fixture, artifacts } = setup({
			guard: async () => {
				if (!allow) throw new Error('guard denied')
			}
		})
		await fixture.prepare('run-0005', prepareInput)
		const before = [...artifacts.writes]
		allow = false

		await expect(fixture.restore('run-0005')).rejects.toThrow('guard denied')
		expect(artifacts.writes).toEqual(before)
	})

	it('phục hồi giữ nguyên BSON và _id của bản ghi đã xóa trước khi dọn dữ liệu của run', async () => {
		const { fixture, artifacts, journal } = setup()
		await fixture.prepare('run-0006', prepareInput)
		const backups = must(await journal.load('run-0006')).backups

		const report = await fixture.restore('run-0006')

		const inserted = artifacts.writes.filter((entry) => entry.startsWith('insert'))
		backups.forEach((backup) => expect(inserted).toContain(`insert:${key(backup.ref)}`))
		const restoredDoc = EJSON.parse(backups[0].snapshot, { relaxed: false }) as Record<string, unknown>
		expect(restoredDoc._id).toBeInstanceOf(mongoose.Types.ObjectId)
		expect(restoredDoc.qty).toBeInstanceOf(mongoose.mongo.Long)
		expect(restoredDoc.price).toBeInstanceOf(mongoose.Types.Decimal128)
		expect(restoredDoc.created_at).toBeInstanceOf(Date)
		expect(EJSON.stringify(restoredDoc, { relaxed: false })).toBe(backups[0].snapshot)
		expect(report).toEqual({ backedUp: 2, restored: 2, removed: 3, alreadyRemoved: 0, conflicts: 0 })
		expect(artifacts.data.size).toBe(0)
		expect((await journal.load('run-0006'))?.phase).toBe('verified')
	})

	it('lỗi khi ghi nhật ký sao lưu thì không xóa bản ghi nào', async () => {
		const { fixture, artifacts, journal } = setup()
		journal.failOnPhase = 'deleting'

		await expect(fixture.prepare('run-0007', prepareInput)).rejects.toThrow('simulated crash')
		expect(artifacts.writes.some((entry) => entry.startsWith('delete'))).toBe(false)
		expect((await journal.load('run-0007'))?.phase).toBe('prepared')
	})

	it('crash giữa lúc xóa: tiến trình mới đọc nhật ký bền và phục hồi đủ, không mất backup', async () => {
		const { fixture, artifacts, make } = setup()
		artifacts.failDeleteAfter = 1

		await expect(fixture.prepare('run-0008', prepareInput)).rejects.toThrow('simulated crash')
		artifacts.failDeleteAfter = Infinity
		const report = await make().restore('run-0008')

		expect(report).toEqual({ backedUp: 2, restored: 1, removed: 3, alreadyRemoved: 0, conflicts: 0 })
		expect(artifacts.data.size).toBe(0)
	})

	it('crash trước cleanup: chạy phục hồi lặp lại là idempotent', async () => {
		const { fixture, artifacts, make } = setup()
		await fixture.prepare('run-0009', prepareInput)

		const first = await make().restore('run-0009')
		const writesAfterFirst = artifacts.writes.length
		const second = await make().restore('run-0009')

		expect(first.conflicts).toBe(0)
		expect(second).toEqual({ backedUp: 2, restored: 0, removed: 0, alreadyRemoved: 0, conflicts: 0 })
		expect(artifacts.writes).toHaveLength(writesAfterFirst)
	})

	it('dữ liệu bị đổi ngoài run thì báo xung đột, không ghi đè và giữ backup', async () => {
		const { fixture, artifacts, journal } = setup()
		await fixture.prepare('run-0010', prepareInput)
		const backup = must(await journal.load('run-0010')).backups[0]
		artifacts.data.set(key(backup.ref), '{"changed":"outside"}')

		const error = await fixture.restore('run-0010').catch((caught: unknown) => caught)

		expect(error).toBeInstanceOf(BlankEpcRestoreConflictError)
		expect((error as BlankEpcRestoreConflictError).report.conflicts).toBe(1)
		expect((error as Error).message).not.toMatch(/3034/)
		expect(artifacts.data.get(key(backup.ref))).toBe('{"changed":"outside"}')
		expect((await journal.load('run-0010'))?.phase).not.toBe('verified')
		await expect(fixture.discardBackup('run-0010')).rejects.toThrow('not verified')
		expect(journal.saved.has('run-0010')).toBe(true)
	})

	it('chỉ đăng ký tác động do run tạo; bản ghi không thuộc run bị từ chối', async () => {
		const { fixture, artifacts } = setup()
		await fixture.prepare('run-0011', prepareInput)
		const foreign = mongoRef(EPCS, new mongoose.Types.ObjectId())
		artifacts.put(foreign, { epc: '3034FFFFFFFFFFFFFFFFFFFF' })

		await expect(fixture.registerCreated('run-0011', foreign)).rejects.toThrow('not owned by run')
		await fixture.restore('run-0011')
		expect(artifacts.data.has(key(foreign))).toBe(true)
	})

	it('dọn tác động Mongo/Redis/SQL/job do run tạo theo định danh chính xác', async () => {
		const { fixture, artifacts } = setup()
		const { runEpcs } = await fixture.prepare('run-0012', prepareInput)
		const created: ArtifactRef[] = [
			mongoRef(EPCS, new mongoose.Types.ObjectId()),
			{ store: 'redis', container: 'transactions:inbound', id: 'run-0012:tx1' },
			{ store: 'sql', container: 'dv_InvRFIDrecorddet', id: `EPC=${runEpcs[0]}` },
			{ store: 'queue', container: 'import-inoutbound-epcs', id: 'job-run-0012-1' }
		]
		for (const ref of created) {
			artifacts.put(ref, { epc: runEpcs[0], marker: ref.id })
			await fixture.registerCreated('run-0012', ref)
		}
		const untouched = mongoRef(EPCS, new mongoose.Types.ObjectId())
		artifacts.put(untouched, { epc: 'OLDDATA' })

		const report = await fixture.restore('run-0012')

		expect(report.removed).toBe(3 + created.length)
		created.forEach((ref) => expect(artifacts.data.has(key(ref))).toBe(false))
		expect(artifacts.data.has(key(untouched))).toBe(true)
	})

	it('tác động do run tạo bị đổi ngoài run (mất dấu sở hữu) thì báo xung đột, không xóa', async () => {
		const { fixture, artifacts } = setup()
		const { runEpcs } = await fixture.prepare('run-0013', prepareInput)
		const ref = mongoRef(EPCS, new mongoose.Types.ObjectId())
		artifacts.put(ref, { epc: runEpcs[0] })
		await fixture.registerCreated('run-0013', ref)
		artifacts.put(ref, { epc: 'REASSIGNED' })

		await expect(fixture.restore('run-0013')).rejects.toBeInstanceOf(BlankEpcRestoreConflictError)
		expect(artifacts.data.has(key(ref))).toBe(true)
	})

	it('job/CDC chưa xong khi hết thời gian chờ thì fail-closed, không ghi gì và giữ backup', async () => {
		const { fixture, artifacts, journal } = setup({ settle: async () => ({ settled: false, emitted: [] }) })
		await fixture.prepare('run-0014', prepareInput)
		const before = [...artifacts.writes]

		await expect(fixture.restore('run-0014')).rejects.toBeInstanceOf(BlankEpcRestoreBlockedError)
		expect(artifacts.writes).toEqual(before)
		expect((await journal.load('run-0014'))?.phase).toBe('deleted')
	})

	it('truyền runId, EPC của run và timeout cho cơ chế chờ job/CDC', async () => {
		const { fixture, settle } = setup()
		const { runEpcs } = await fixture.prepare('run-0015', prepareInput)

		await fixture.restore('run-0015')

		expect(settle.waitUntilSettled).toHaveBeenCalledWith({ runId: 'run-0015', runEpcs, timeoutMs: 1000 })
	})

	it('sự kiện do chính việc phục hồi sinh ra: tác động thuộc run được dọn, tác động lạ báo xung đột', async () => {
		const artifactsHolder: { runEpcs: string[] } = { runEpcs: [] }
		const owned: ArtifactRef = { store: 'sql', container: 'dv_rfidmatchmst_cust', id: 'cdc-1' }
		const foreign: ArtifactRef = { store: 'sql', container: 'dv_rfidmatchmst_cust', id: 'cdc-2' }
		let call = 0
		const { fixture, artifacts } = setup({
			settle: async () => {
				call += 1
				return call === 2 ? settled([owned, foreign]) : settled()
			}
		})
		artifactsHolder.runEpcs = (await fixture.prepare('run-0016', prepareInput)).runEpcs
		artifacts.put(owned, { epc: artifactsHolder.runEpcs[0] })
		artifacts.put(foreign, { epc: 'OLDDATA' })

		const error = await fixture.restore('run-0016').catch((caught: unknown) => caught)

		expect(error).toBeInstanceOf(BlankEpcRestoreConflictError)
		expect((error as BlankEpcRestoreConflictError).report.conflicts).toBe(1)
		expect(artifacts.data.has(key(owned))).toBe(false)
		expect(artifacts.data.has(key(foreign))).toBe(true)
	})

	it('chỉ xóa backup sau khi phục hồi đã xác minh', async () => {
		const { fixture, journal } = setup()
		await fixture.prepare('run-0017', prepareInput)

		await expect(fixture.discardBackup('run-0017')).rejects.toThrow('not verified')
		await fixture.restore('run-0017')
		await fixture.discardBackup('run-0017')

		expect(journal.saved.has('run-0017')).toBe(false)
	})

	// Quyết định 3 (tem trắng khi quét xuất) cần luồng quét thật; chuyển sang Task 6.

	it('guard đổi sang từ chối trong lúc chờ job/CDC thì phục hồi không ghi/xóa gì', async () => {
		let allow = true
		const { fixture, artifacts, journal } = setup({
			guard: async () => {
				if (!allow) throw new Error('guard denied after settle')
			},
			settle: async () => {
				allow = false
				return settled()
			}
		})
		await fixture.prepare('run-0019', prepareInput)
		const before = [...artifacts.writes]

		await expect(fixture.restore('run-0019')).rejects.toThrow('guard denied after settle')
		expect(artifacts.writes).toEqual(before)
		expect(must(await journal.load('run-0019')).phase).toBe('deleted')
	})

	it('runId chỉ khớp nguyên vẹn: run-0001 không sở hữu bản ghi đánh dấu run-00010', async () => {
		const owned: ArtifactRef = { store: 'redis', container: 'transactions:inbound', id: 'k-1' }
		let call = 0
		const { fixture, artifacts } = setup({
			settle: async () => {
				call += 1
				return call === 1 ? settled([owned]) : settled()
			}
		})
		await fixture.prepare('run-0001', prepareInput)
		artifacts.put(owned, { test_run_id: 'run-00010' })

		await expect(fixture.registerCreated('run-0001', owned)).rejects.toThrow('not owned by run')
		const error = await fixture.restore('run-0001').catch((caught: unknown) => caught)

		expect(error).toBeInstanceOf(BlankEpcRestoreConflictError)
		expect(artifacts.data.has(key(owned))).toBe(true)
	})
})

describe('createMongoArtifactPort', () => {
	it('đọc snapshot giữ nguyên Long/Int32/Double, không bị promote thành number', async () => {
		const { BSON } = mongoose.mongo
		const original = {
			_id: new mongoose.Types.ObjectId(),
			long: BSON.Long.fromNumber(5),
			int: new BSON.Int32(7),
			double: new BSON.Double(1)
		}
		const stored = BSON.serialize(original)
		const db = {
			collection: () => ({
				findOne: async (_filter: unknown, options?: mongoose.mongo.BSON.DeserializeOptions) =>
					BSON.deserialize(stored, options)
			})
		} as unknown as mongoose.mongo.Db

		const snapshot = await createMongoArtifactPort(db).read(mongoRef(EPCS, original._id))

		expect(snapshot).toBe(EJSON.stringify(original, { relaxed: false }))
	})
})

describe('createFileJournalStore', () => {
	const dir = path.join(process.cwd(), '.tmp', `blank-epc-journal-${process.pid}`)
	afterAll(() => {
		for (const file of fs.existsSync(dir) ? fs.readdirSync(dir) : []) fs.unlinkSync(path.join(dir, file))
		if (fs.existsSync(dir)) fs.rmdirSync(dir)
	})

	it('nhật ký bền theo runId đọc lại được từ instance mới, giữ nguyên snapshot EJSON', async () => {
		const snapshot = EJSON.stringify({ _id: new mongoose.Types.ObjectId() }, { relaxed: false })
		const journal: BlankEpcJournal = {
			runId: 'run-file-1',
			phase: 'deleted',
			runEpcs: [],
			fixtures: [],
			backups: [{ ref: mongoRef(MATCH, new mongoose.Types.ObjectId()), snapshot }],
			created: []
		}
		await createFileJournalStore(dir).save(journal)

		expect(await createFileJournalStore(dir).load('run-file-1')).toEqual(journal)
		expect(fs.readdirSync(dir)).toEqual(['run-file-1.json'])
	})

	it('từ chối runId có thể thoát khỏi thư mục nhật ký', async () => {
		await expect(createFileJournalStore(dir).load('../escape')).rejects.toThrow('Invalid runId')
	})
})
