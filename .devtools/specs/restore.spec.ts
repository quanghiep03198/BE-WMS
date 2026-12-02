import Redis from 'ioredis'
import { mongo } from 'mongoose'
import { SuperJson } from '../../src/common/utils/json.util'
import { executeRestore, listTransactions, previewRestore, type TestSqlAdapter } from '../restore'

const client = new mongo.MongoClient('mongodb://127.0.0.1')
const db = client.db('fixture')
const redis = new Redis({ lazyConnect: true })
const sql: TestSqlAdapter = {
	connect: jest.fn().mockResolvedValue(undefined),
	deleteReaderRecords: jest.fn().mockResolvedValue(undefined),
	disconnect: jest.fn().mockResolvedValue(undefined)
}
const context = { client, db, redis, sql }
const request = { flow: 'inbound' as const, id: 'SI-demo' }
const qty = { stocked_in_qty: 1, total_recall_tx: 0, total_return_tx: 0, shipped_out_qty: 0 }
let snapshot: Record<string, unknown>
let epcs: mongo.WithId<mongo.Document>[]
let snapshots: string[]
let writes: { collection: string; filter: mongo.Document; update: mongo.Document }[]
let targets: Record<string, mongo.Document>

beforeEach(() => {
	jest.clearAllMocks()
	snapshot = {
		id: 'SI-demo',
		mo_no: 'MO1',
		tx_type: 'stock_in',
		tx_at: '2026-12-02 12:00:00',
		changes: { S: qty },
		voided: false
	}
	epcs = [
		{
			_id: new mongo.ObjectId(),
			epc: 'A',
			mo_no: 'MO1',
			size_numcode: 'S',
			status: 'instock',
			deleted: false,
			last_tx: 'SI-demo',
			inbound_times: 1
		}
	]
	snapshots = [SuperJson.stringify(snapshot)]
	writes = []
	jest.spyOn(redis, 'lrange').mockImplementation(async () => snapshots)
	jest.spyOn(redis, 'eval').mockResolvedValue(1)
	const session = client.startSession()
	jest.spyOn(client, 'startSession').mockReturnValue(session)
	jest.spyOn(session, 'endSession').mockResolvedValue(undefined)
	jest.spyOn(session, 'withTransaction').mockImplementation(async (fn) => fn(session))
	const cursor = db.collection('finished_goods_epcs').find()
	jest.spyOn(cursor, 'toArray').mockImplementation(async () => epcs)
	jest.spyOn(mongo.Collection.prototype, 'find').mockReturnValue(cursor)
	const target = {
		size_ledger: {
			S: { order_qty: 200, stocked_in_qty: 100, shipped_out_qty: 10, total_return_tx: 100, total_recall_tx: 100 }
		},
		shipping_progress: { MO1: { S: 100 }, MO2: { S: 100 }, S: { shipped_out_qty: 100 } },
		transaction_history: { 'SI-demo': { voided: false } }
	}
	targets = Object.fromEntries(
		[
			'daily_mo_inventory_ledger',
			'daily_po_shipping_progress',
			'manufacturing_orders',
			'mo_inventory_audit',
			'purchase_orders'
		].map((name) => [name, structuredClone(target)])
	)
	jest.spyOn(mongo.Collection.prototype, 'findOne').mockImplementation(async function (this: mongo.Collection) {
		return targets[this.collectionName] ?? null
	})
	jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['A01'])
	jest.spyOn(mongo.Collection.prototype, 'updateOne').mockImplementation(async function (
		this: mongo.Collection,
		filter,
		update
	) {
		writes.push({ collection: this.collectionName, filter, update })
		return { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null }
	})
	jest.spyOn(mongo.Collection.prototype, 'updateMany').mockImplementation(async function (
		this: mongo.Collection,
		filter,
		update
	) {
		writes.push({ collection: this.collectionName, filter, update })
		const count = Array.isArray(filter.epc?.$in) ? filter.epc.$in.length : epcs.length
		return {
			acknowledged: true,
			matchedCount: count,
			modifiedCount: count,
			upsertedCount: 0,
			upsertedId: null
		}
	})
})
afterEach(() => jest.restoreAllMocks())
afterAll(() => redis.disconnect())

it('previews nested snapshots without writes', async () => {
	const preview = await previewRestore(context, request)
	expect(preview).toMatchObject({
		reversible: true,
		epcCount: 1,
		database: 'fixture',
		snapshotSummary: { MO1: { S: qty } }
	})
	expect(writes).toEqual([])
})

it.each(['stock_in', 'recall', 'return', 'stock_out'])('restores correct %s quantities and EPC state', async (kind) => {
	const outbound = kind === 'stock_out'
	const field =
		kind === 'return'
			? 'total_return_tx'
			: kind === 'recall'
				? 'total_recall_tx'
				: outbound
					? 'shipped_out_qty'
					: 'stocked_in_qty'
	snapshot.tx_type = kind === 'return' ? 'stock_in' : kind
	const delta = { ...qty, stocked_in_qty: 0, [field]: 1 }
	snapshot.changes = outbound ? [{ mo_no: 'MO1', size_ledger: { S: delta } }] : { S: delta }
	if (outbound) snapshot.po = 'PO1'
	epcs[0].status = outbound ? 'shipped' : kind === 'recall' ? 'recalled' : 'instock'
	epcs[0].inbound_times = kind === 'return' ? 2 : 1
	if (kind === 'recall') epcs[0].previous_status = 'instock'
	if (outbound) epcs[0].po = 'PO1'
	snapshots = [SuperJson.stringify(snapshot)]
	const req = { ...request, flow: outbound ? ('outbound' as const) : ('inbound' as const) }
	const preview = await previewRestore(context, req)
	expect(preview.reversible).toBe(true)
	expect(await executeRestore(context, { ...req, fingerprint: preview.fingerprint })).toMatchObject({
		voided: true,
		epcCount: 1
	})
	expect(writes.find((item) => item.collection === 'manufacturing_orders')?.update.$inc).toEqual({
		[`size_ledger.S.${field}`]: -1
	})
	const expectedStatus = outbound
		? 'scanning'
		: kind === 'recall'
			? 'instock'
			: kind === 'return'
				? 'recalled'
				: 'scanning'
	expect(writes.find((item) => item.collection === 'finished_goods_epcs')?.update.$set.status).toBe(expectedStatus)
	if (kind === 'recall' || kind === 'return') expect(sql.deleteReaderRecords).not.toHaveBeenCalled()
	else expect(sql.deleteReaderRecords).toHaveBeenCalledWith(['A'], outbound ? '103' : '101')
})

it.each(['voided', 'missing', 'mismatch', 'malformed', 'stale-owner'])('refuses %s before writes', async (kind) => {
	if (kind === 'voided') {
		snapshot.voided = true
		snapshots = [SuperJson.stringify(snapshot)]
	}
	if (kind === 'missing') snapshots = []
	if (kind === 'mismatch') epcs = []
	if (kind === 'malformed') snapshots = ['not-json']
	if (kind === 'stale-owner') epcs[0].last_tx = 'NEW'
	await expect(executeRestore(context, { ...request, fingerprint: 'old' })).rejects.toThrow()
	expect(writes).toEqual([])
	expect(sql.deleteReaderRecords).not.toHaveBeenCalled()
})

it('lists malformed entries as explicit issues', async () => {
	snapshots.push('not-json')
	const result = await listTransactions(redis, 'inbound')
	expect(result.rows).toHaveLength(1)
	expect(result.issues).toHaveLength(1)
})

it('rejects missing ledger targets and insufficient counters in preflight', async () => {
	jest.spyOn(mongo.Collection.prototype, 'findOne').mockResolvedValue(null)
	expect(await previewRestore(context, request)).toMatchObject({ reversible: false })
	jest.spyOn(mongo.Collection.prototype, 'findOne').mockResolvedValue({ size_ledger: { S: { stocked_in_qty: 0 } } })
	expect(await previewRestore(context, request)).toMatchObject({ reversible: false })
	expect(writes).toEqual([])
})

it('reports a partial restoration when MSSQL fails after Mongo', async () => {
	jest.spyOn(console, 'error').mockImplementation(() => undefined)
	const preview = await previewRestore(context, request)
	jest.mocked(sql.deleteReaderRecords).mockRejectedValueOnce(new Error('SQL fixture failure'))
	await expect(executeRestore(context, { ...request, fingerprint: preview.fingerprint })).rejects.toMatchObject({
		completed: ['preflight', 'mongo'],
		failedPhase: 'mssql',
		outcomeUnknown: true
	})
	expect(redis.eval).not.toHaveBeenCalled()
})

it('marks Redis by exact raw snapshot, never by a stale list index', async () => {
	const original = snapshots[0]
	const preview = await previewRestore(context, request)
	snapshots.unshift(SuperJson.stringify({ ...snapshot, id: 'SI-new' }))
	await executeRestore(context, { ...request, fingerprint: preview.fingerprint })
	expect(redis.eval).toHaveBeenCalledWith(
		expect.stringContaining('LINDEX'),
		1,
		'transactions:inbound',
		original,
		expect.any(String)
	)
})

it('reports changed Redis snapshots after Mongo/MSSQL as partial, never success', async () => {
	const preview = await previewRestore(context, request)
	jest.spyOn(redis, 'eval').mockResolvedValue(0)
	await expect(executeRestore(context, { ...request, fingerprint: preview.fingerprint })).rejects.toMatchObject({
		completed: ['preflight', 'mongo', 'mssql'],
		failedPhase: 'redis'
	})
})

it('marks a lost Redis acknowledgment as an unknown outcome', async () => {
	jest.spyOn(console, 'error').mockImplementation(() => undefined)
	const preview = await previewRestore(context, request)
	jest.spyOn(redis, 'eval').mockRejectedValue(new Error('Connection lost after eval'))
	await expect(executeRestore(context, { ...request, fingerprint: preview.fingerprint })).rejects.toMatchObject({
		completed: ['preflight', 'mongo', 'mssql'],
		failedPhase: 'redis',
		outcomeUnknown: true
	})
})

it('will not decrement quantities again after EPC restoration', async () => {
	const preview = await previewRestore(context, request)
	await executeRestore(context, { ...request, fingerprint: preview.fingerprint })
	epcs[0].status = 'scanning'
	epcs[0].inbound_times = 0
	writes = []
	await expect(executeRestore(context, { ...request, fingerprint: preview.fingerprint })).rejects.toMatchObject({
		statusCode: 409
	})
	expect(writes).toEqual([])
})

it('restores outbound quantities for multiple MOs without losing PO totals', async () => {
	snapshot.tx_type = 'stock_out'
	snapshot.po = 'PO1'
	snapshot.changes = ['MO1', 'MO2'].map((mo_no) => ({ mo_no, size_ledger: { S: { shipped_out_qty: 1 } } }))
	epcs[0].status = 'shipped'
	epcs[0].po = 'PO1'
	epcs.push({ ...epcs[0], _id: new mongo.ObjectId(), epc: 'B', mo_no: 'MO2' })
	snapshots = [SuperJson.stringify(snapshot)]
	const req = { ...request, flow: 'outbound' as const }
	const preview = await previewRestore(context, req)
	await executeRestore(context, { ...req, fingerprint: preview.fingerprint })
	expect(
		writes.filter((item) => item.collection === 'daily_po_shipping_progress').map((item) => item.update.$inc)
	).toEqual([{ 'shipping_progress.MO1.S': -1, 'shipping_progress.MO2.S': -1 }])
	expect(writes.find((item) => item.collection === 'purchase_orders')?.update.$inc).toEqual({
		'shipping_progress.S.shipped_out_qty': -2
	})
})

it('aborts Mongo when guarded EPC ownership update no longer matches', async () => {
	const preview = await previewRestore(context, request)
	jest.spyOn(mongo.Collection.prototype, 'updateMany').mockResolvedValue({
		acknowledged: true,
		matchedCount: 0,
		modifiedCount: 0,
		upsertedCount: 0,
		upsertedId: null
	})
	await expect(executeRestore(context, { ...request, fingerprint: preview.fingerprint })).rejects.toMatchObject({
		failedPhase: 'mongo'
	})
	expect(sql.deleteReaderRecords).not.toHaveBeenCalled()
})

function recallFixture() {
	snapshot.tx_type = 'recall'
	snapshot.changes = { S: { total_recall_tx: 1 } }
	epcs[0].status = 'recalled'
	epcs[0].previous_status = 'instock'
	snapshots = [SuperJson.stringify(snapshot)]
}

it('refuses recall reversal when replacement stock has filled the MO capacity', async () => {
	recallFixture()
	targets.manufacturing_orders.size_ledger.S = {
		order_qty: 10,
		stocked_in_qty: 11,
		total_return_tx: 0,
		total_recall_tx: 1,
		shipped_out_qty: 0
	}
	const preview = await previewRestore(context, request)
	expect(preview.reversible).toBe(false)
	expect(preview.issues.join(' ')).toMatch(/quantity|capacity/i)
	await expect(executeRestore(context, { ...request, fingerprint: preview.fingerprint })).rejects.toMatchObject({
		statusCode: 409
	})
	expect(writes).toEqual([])
})

it('revalidates MO inventory bounds inside the Mongo transaction before EPC writes', async () => {
	recallFixture()
	const preview = await previewRestore(context, request)
	const session = client.startSession()
	jest.spyOn(session, 'withTransaction').mockImplementation(async (fn) => {
		targets.manufacturing_orders.size_ledger.S.order_qty = 100
		return fn(session)
	})
	await expect(executeRestore(context, { ...request, fingerprint: preview.fingerprint })).rejects.toMatchObject({
		failedPhase: 'mongo'
	})
	expect(writes).toEqual([])
})

it('restores recalled EPCs to their individually verified previous statuses', async () => {
	recallFixture()
	snapshot.changes = { S: { total_recall_tx: 2 } }
	snapshots = [SuperJson.stringify(snapshot)]
	epcs.push({ ...epcs[0], _id: new mongo.ObjectId(), epc: 'B', previous_status: 'scanning' })
	const preview = await previewRestore(context, request)
	await executeRestore(context, { ...request, fingerprint: preview.fingerprint })
	const updates = writes.filter((item) => item.collection === 'finished_goods_epcs')
	expect(updates.map((item) => [item.filter.epc.$in, item.update.$set.status]).sort()).toEqual([
		[['A'], 'instock'],
		[['B'], 'scanning']
	])
	expect(updates.every((item) => Object.hasOwn(item.update.$unset, 'previous_status'))).toBe(true)
})

it('refuses recall reversal when the prior EPC status is unknown', async () => {
	recallFixture()
	delete epcs[0].previous_status
	const preview = await previewRestore(context, request)
	expect(preview.reversible).toBe(false)
	expect(preview.issues.join(' ')).toMatch(/previous|prior/i)
})

it.each(['daily_mo_inventory_ledger', 'daily_po_shipping_progress'])(
	'requires the matching unvoided history in %s',
	async (collection) => {
		const req = collection === 'daily_po_shipping_progress' ? { ...request, flow: 'outbound' as const } : request
		if (req.flow === 'outbound') {
			snapshot.tx_type = 'stock_out'
			snapshot.po = 'PO1'
			snapshot.changes = [{ mo_no: 'MO1', size_ledger: { S: { shipped_out_qty: 1 } } }]
			epcs[0].status = 'shipped'
			epcs[0].po = 'PO1'
			snapshots = [SuperJson.stringify(snapshot)]
		}
		delete targets[collection].transaction_history['SI-demo']
		const preview = await previewRestore(context, req)
		expect(preview.reversible).toBe(false)
		await expect(executeRestore(context, { ...req, fingerprint: preview.fingerprint })).rejects.toMatchObject({
			statusCode: 409
		})
		expect(writes).toEqual([])
	}
)

it('guards the persisted history identity and void flag on the daily ledger update', async () => {
	const preview = await previewRestore(context, request)
	await executeRestore(context, { ...request, fingerprint: preview.fingerprint })
	const daily = writes.find((item) => item.collection === 'daily_mo_inventory_ledger')
	expect(daily?.filter).toMatchObject({
		'transaction_history.SI-demo': { $exists: true },
		'transaction_history.SI-demo.voided': { $ne: true }
	})
})
