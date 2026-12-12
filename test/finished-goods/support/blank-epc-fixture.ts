import mongoose from 'mongoose'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const { EJSON } = mongoose.mongo.BSON
// Giữ nguyên kiểu BSON (Long/Int32/Double/Binary) khi đọc để snapshot so khớp chính xác.
const BSON_READ_OPTIONS = { promoteLongs: false, promoteValues: false, promoteBuffers: false }
const RUN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{7,63}$/

export type ArtifactStoreKind = 'mongo' | 'redis' | 'sql' | 'queue'

/** `id` của Mongo là EJSON canonical của `_id`, để giữ nguyên kiểu BSON. */
export interface ArtifactRef {
	store: ArtifactStoreKind
	container: string
	id: string
}

/** Snapshot là EJSON canonical; mọi thao tác ghi chỉ theo định danh chính xác. */
export interface ArtifactPort {
	read(ref: ArtifactRef): Promise<string | null>
	insertExact(ref: ArtifactRef, snapshot: string): Promise<void>
	/** Chỉ xóa khi bản ghi hiện tại đúng bằng `expectedSnapshot`; trả `false` nếu không khớp. */
	deleteExact(ref: ArtifactRef, expectedSnapshot: string): Promise<boolean>
}

export interface SettlePort {
	/** Chờ job/CDC/worker liên quan tới run hoàn tất; trả các tác động phát sinh trong lúc chờ. */
	waitUntilSettled(input: {
		runId: string
		runEpcs: string[]
		timeoutMs: number
	}): Promise<{ settled: boolean; emitted: ArtifactRef[] }>
}

export interface BlankEpcJournal {
	runId: string
	phase: 'prepared' | 'deleting' | 'deleted' | 'restored' | 'verified'
	runEpcs: string[]
	fixtures: Array<{ ref: ArtifactRef; snapshot: string }>
	backups: Array<{ ref: ArtifactRef; snapshot: string }>
	created: ArtifactRef[]
}

export interface JournalStore {
	load(runId: string): Promise<BlankEpcJournal | null>
	save(journal: BlankEpcJournal): Promise<void>
	remove(runId: string): Promise<void>
}

export interface BlankEpcReport {
	backedUp: number
	restored: number
	removed: number
	alreadyRemoved: number
	conflicts: number
}

export interface BlankEpcFixtureDeps {
	/** Guard đích test; phải ném lỗi nếu đích không được duyệt. */
	guard: () => Promise<void>
	artifacts: ArtifactPort
	settle: SettlePort
	journal: JournalStore
	settleTimeoutMs: number
}

export interface PrepareBlankEpcInput {
	matchCollection: string
	matchCount: number
	blankCount: number
	buildMatch: (epc: string, index: number) => Record<string, unknown>
}

export class BlankEpcRestoreConflictError extends Error {
	constructor(readonly report: BlankEpcReport) {
		super(`Blank EPC restore found ${report.conflicts} conflict(s); backup kept, nothing overwritten`)
	}
}

export class BlankEpcRestoreBlockedError extends Error {
	constructor() {
		super('Jobs/CDC did not settle before timeout; restore stopped, backup kept')
	}
}

export function mongoRef(collection: string, id: unknown): ArtifactRef {
	return { store: 'mongo', container: collection, id: EJSON.stringify(id, { relaxed: false }) }
}

function assertRunId(runId: string): void {
	if (!RUN_ID_PATTERN.test(runId)) throw new Error('Invalid runId')
}

const sameRef = (a: ArtifactRef, b: ArtifactRef) => a.store === b.store && a.container === b.container && a.id === b.id

function runEpc(runId: string, index: number): string {
	const hex = createHash('sha256').update(`${runId}:${index}`).digest('hex').slice(0, 20).toUpperCase()
	return `3034${hex.startsWith('29') ? `A${hex.slice(1)}` : hex}`
}

export class BlankEpcFixture {
	constructor(private readonly deps: BlankEpcFixtureDeps) {}

	async prepare(runId: string, input: PrepareBlankEpcInput): Promise<{ runEpcs: string[]; blankEpcs: string[] }> {
		assertRunId(runId)
		if (input.blankCount < 0 || input.blankCount > input.matchCount) throw new Error('Invalid blankCount')
		await this.deps.guard()
		if (await this.deps.journal.load(runId)) throw new Error('runId already has a journal')

		const runEpcs = Array.from({ length: input.matchCount }, (_, index) => runEpc(runId, index))
		const fixtures = runEpcs.map((epc, index) => {
			const doc = { _id: new mongoose.Types.ObjectId(), ...input.buildMatch(epc, index), epc }
			return { ref: mongoRef(input.matchCollection, doc._id), snapshot: EJSON.stringify(doc, { relaxed: false }) }
		})
		const journal: BlankEpcJournal = { runId, phase: 'prepared', runEpcs, fixtures, backups: [], created: [] }
		await this.deps.journal.save(journal)
		for (const fixture of fixtures) await this.insertGuarded(fixture.ref, fixture.snapshot)

		const selected = fixtures.slice(0, input.blankCount)
		for (const fixture of selected) {
			const current = await this.deps.artifacts.read(fixture.ref)
			if (current !== fixture.snapshot) throw new Error('Selected match changed before backup')
		}
		journal.backups = selected.map((fixture) => ({ ...fixture }))
		journal.phase = 'deleting'
		await this.deps.journal.save(journal)

		await this.deps.guard()
		for (const backup of journal.backups) {
			if (!(await this.deleteGuarded(backup.ref, backup.snapshot)))
				throw new Error('Selected match changed before delete')
		}
		journal.phase = 'deleted'
		await this.deps.journal.save(journal)
		return { runEpcs, blankEpcs: runEpcs.slice(0, input.blankCount) }
	}

	async registerCreated(runId: string, ref: ArtifactRef): Promise<void> {
		const journal = await this.loadJournal(runId)
		const current = await this.deps.artifacts.read(ref)
		if (current === null || !this.isOwned(journal, current)) throw new Error('Artifact not owned by run')
		if (!journal.created.some((existing) => sameRef(existing, ref))) {
			journal.created.push(ref)
			await this.deps.journal.save(journal)
		}
	}

	async restore(runId: string): Promise<BlankEpcReport> {
		const journal = await this.loadJournal(runId)
		const report: BlankEpcReport = {
			backedUp: journal.backups.length,
			restored: 0,
			removed: 0,
			alreadyRemoved: 0,
			conflicts: 0
		}
		await this.deps.guard()
		if (journal.phase === 'verified') {
			await this.verifyRemoved(journal, report)
			if (report.conflicts) throw new BlankEpcRestoreConflictError(report)
			return report
		}

		const before = await this.settle(journal)
		const foreign = await this.adoptEmitted(journal, before)
		report.conflicts += foreign.length

		if (journal.phase !== 'restored') {
			for (const backup of journal.backups) {
				const current = await this.deps.artifacts.read(backup.ref)
				if (current === backup.snapshot) continue
				if (current !== null) {
					report.conflicts += 1
					continue
				}
				await this.insertGuarded(backup.ref, backup.snapshot)
				report.restored += 1
			}
			if (report.conflicts) throw new BlankEpcRestoreConflictError(report)
			journal.phase = 'restored'
			await this.deps.journal.save(journal)
		}

		await this.deps.guard()
		await this.removeOwned(journal, [...journal.fixtures.map((fixture) => fixture.ref), ...journal.created], report)

		const after = await this.settle(journal)
		const emittedByRestore = after.filter((ref) => !journal.created.some((existing) => sameRef(existing, ref)))
		const foreignAfter = await this.adoptEmitted(journal, emittedByRestore)
		report.conflicts += foreignAfter.length
		await this.removeOwned(
			journal,
			emittedByRestore.filter((ref) => !foreignAfter.some((other) => sameRef(other, ref))),
			report
		)
		await this.verifyRemoved(journal, report)
		if (report.conflicts) throw new BlankEpcRestoreConflictError(report)

		journal.phase = 'verified'
		await this.deps.journal.save(journal)
		return report
	}

	async discardBackup(runId: string): Promise<void> {
		const journal = await this.loadJournal(runId)
		if (journal.phase !== 'verified') throw new Error('Restore not verified; backup kept')
		await this.deps.journal.remove(runId)
	}

	private async loadJournal(runId: string): Promise<BlankEpcJournal> {
		assertRunId(runId)
		const journal = await this.deps.journal.load(runId)
		if (!journal) throw new Error('No journal for runId')
		return journal
	}

	/** Guard đích test ngay trước mỗi lệnh ghi/xóa, vì đích có thể đổi trong lúc chờ job/CDC. */
	private async insertGuarded(ref: ArtifactRef, snapshot: string): Promise<void> {
		await this.deps.guard()
		await this.deps.artifacts.insertExact(ref, snapshot)
	}

	private async deleteGuarded(ref: ArtifactRef, expectedSnapshot: string): Promise<boolean> {
		await this.deps.guard()
		return this.deps.artifacts.deleteExact(ref, expectedSnapshot)
	}

	/** Sở hữu khi một giá trị chuỗi trong snapshot bằng nguyên vẹn runId hoặc EPC của run. */
	private isOwned(journal: BlankEpcJournal, snapshot: string): boolean {
		let parsed: unknown
		try {
			parsed = JSON.parse(snapshot)
		} catch {
			return false
		}
		const markers = new Set([journal.runId, ...journal.runEpcs])
		const visit = (value: unknown): boolean => {
			if (typeof value === 'string') return markers.has(value)
			if (Array.isArray(value)) return value.some(visit)
			if (value && typeof value === 'object') return Object.values(value).some(visit)
			return false
		}
		return visit(parsed)
	}

	private async settle(journal: BlankEpcJournal): Promise<ArtifactRef[]> {
		const result = await this.deps.settle.waitUntilSettled({
			runId: journal.runId,
			runEpcs: journal.runEpcs,
			timeoutMs: this.deps.settleTimeoutMs
		})
		if (!result.settled) throw new BlankEpcRestoreBlockedError()
		return result.emitted
	}

	/** Ghi nhận tác động phát sinh thuộc run vào nhật ký; trả các tác động không thuộc run. */
	private async adoptEmitted(journal: BlankEpcJournal, emitted: ArtifactRef[]): Promise<ArtifactRef[]> {
		const foreign: ArtifactRef[] = []
		let changed = false
		for (const ref of emitted) {
			const current = await this.deps.artifacts.read(ref)
			if (current === null) continue
			if (!this.isOwned(journal, current)) {
				foreign.push(ref)
				continue
			}
			if (!journal.created.some((existing) => sameRef(existing, ref))) {
				journal.created.push(ref)
				changed = true
			}
		}
		if (changed) await this.deps.journal.save(journal)
		return foreign
	}

	private async removeOwned(journal: BlankEpcJournal, refs: ArtifactRef[], report: BlankEpcReport): Promise<void> {
		for (const ref of refs) {
			const current = await this.deps.artifacts.read(ref)
			if (current === null) {
				report.alreadyRemoved += 1
				continue
			}
			if (!this.isOwned(journal, current) || !(await this.deleteGuarded(ref, current))) {
				report.conflicts += 1
				continue
			}
			report.removed += 1
		}
	}

	private async verifyRemoved(journal: BlankEpcJournal, report: BlankEpcReport): Promise<void> {
		for (const ref of [...journal.fixtures.map((fixture) => fixture.ref), ...journal.created]) {
			const current = await this.deps.artifacts.read(ref)
			if (current !== null && this.isOwned(journal, current)) report.conflicts += 1
		}
	}
}

export function createFileJournalStore(dir: string): JournalStore {
	const file = (runId: string) => {
		assertRunId(runId)
		return path.join(dir, `${runId}.json`)
	}
	return {
		async load(runId) {
			const target = file(runId)
			if (!fs.existsSync(target)) return null
			return JSON.parse(await fs.promises.readFile(target, 'utf8')) as BlankEpcJournal
		},
		async save(journal) {
			const target = file(journal.runId)
			await fs.promises.mkdir(dir, { recursive: true })
			const staging = `${target}.${process.pid}.partial`
			const handle = await fs.promises.open(staging, 'w')
			try {
				await handle.writeFile(JSON.stringify(journal))
				await handle.sync()
			} finally {
				await handle.close()
			}
			await fs.promises.rename(staging, target)
		},
		async remove(runId) {
			await fs.promises.unlink(file(runId))
		}
	}
}

/** Adapter Mongo: chỉ hỗ trợ `store: 'mongo'`; Redis/SQL/queue cần adapter riêng sau Task 4. */
export function createMongoArtifactPort(db: mongoose.mongo.Db): ArtifactPort {
	const assertMongo = (ref: ArtifactRef) => {
		if (ref.store !== 'mongo') throw new Error(`Unsupported artifact store: ${ref.store}`)
	}
	const parse = (snapshot: string) => EJSON.parse(snapshot, { relaxed: false }) as mongoose.mongo.Document
	const idOf = (ref: ArtifactRef) => EJSON.parse(ref.id, { relaxed: false }) as unknown
	return {
		async read(ref) {
			assertMongo(ref)
			const doc = await db
				.collection(ref.container)
				.findOne({ _id: idOf(ref) } as mongoose.mongo.Filter<mongoose.mongo.Document>, BSON_READ_OPTIONS)
			return doc ? EJSON.stringify(doc, { relaxed: false }) : null
		},
		async insertExact(ref, snapshot) {
			assertMongo(ref)
			await db.collection(ref.container).insertOne(parse(snapshot))
		},
		async deleteExact(ref, expectedSnapshot) {
			assertMongo(ref)
			const result = await db.collection(ref.container).deleteOne({
				_id: idOf(ref),
				$expr: { $eq: ['$$ROOT', { $literal: parse(expectedSnapshot) }] }
			})
			return result.deletedCount === 1
		}
	}
}
