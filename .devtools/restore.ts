import Redis from 'ioredis'
import { mongo } from 'mongoose'
import mssql from 'mssql'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { migrationMssqlConfig } from '../migrations/helpers/migration-mssql-config'
import { SuperJson } from '../src/common/utils/json.util'
import { DevtoolError, TEST_MSSQL_HOST } from './config'
import type { MongoContext } from './mongo'
import { type StockFlow } from './rfid'

const pathKey = z
	.string()
	.min(1)
	.refine(
		(value) => !/[.$\0]/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value),
		'Unsafe ledger identifier'
	)
const quantity = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const qtySchema = z
	.object({
		stocked_in_qty: quantity.optional(),
		total_recall_tx: quantity.optional(),
		total_return_tx: quantity.optional(),
		shipped_out_qty: quantity.optional()
	})
	.strict()
const ledgerSchema = z.record(pathKey, qtySchema)
const txSchema = z
	.object({
		id: pathKey,
		mo_no: pathKey.optional(),
		po: z.string().min(1).optional(),
		tx_type: z.enum(['stock_in', 'recall', 'stock_out']),
		tx_at: z.string().refine((value) => {
			const date = value.slice(0, 10)
			return (
				/^\d{4}-\d{2}-\d{2}(?:[ T].*)?$/.test(value) &&
				!Number.isNaN(Date.parse(date)) &&
				new Date(date).toISOString().slice(0, 10) === date
			)
		}, 'Invalid transaction date'),
		changes: z.union([ledgerSchema, z.array(z.object({ mo_no: pathKey, size_ledger: ledgerSchema })).min(1)]),
		voided: z.boolean()
	})
	.passthrough()
	.superRefine((tx, ctx) => {
		if (tx.tx_type === 'stock_out' ? !Array.isArray(tx.changes) : Array.isArray(tx.changes) || !tx.mo_no)
			ctx.addIssue({ code: 'custom', message: 'Unsupported transaction snapshot structure' })
	})
type RedisTx = z.infer<typeof txSchema>
export type Qty = { stocked_in_qty: number; total_recall_tx: number; total_return_tx: number; shipped_out_qty: number }
export type QuantitySummary = Record<string, Record<string, Qty>>
type EpcDoc = {
	epc: string
	mo_no: string
	size_numcode: string
	po?: string
	status: string
	previous_status?: string
	inbound_times?: number
	last_tx: string
	deleted: boolean
}
const epcSchema = z.object({
	epc: z.string().trim().min(1),
	mo_no: pathKey,
	size_numcode: pathKey,
	po: z.string().min(1).optional(),
	status: z.string(),
	previous_status: z.string().optional(),
	inbound_times: quantity.optional(),
	last_tx: z.string(),
	deleted: z.boolean()
})
export type RestorePhase = 'preflight' | 'mongo' | 'mssql' | 'redis'
export type RestorePreview = {
	id: string
	flow: StockFlow
	database: string
	txType: RedisTx['tx_type']
	epcCount: number
	reversible: boolean
	fingerprint: string
	snapshotSummary: QuantitySummary
	persistedSummary: QuantitySummary
	issues: string[]
}
export type RestoreResult = { id: string; epcCount: number; completed: RestorePhase[]; voided: true }
export interface TestSqlAdapter {
	connect(): Promise<void>
	deleteReaderRecords(epcs: readonly string[], station: '101' | '103'): Promise<void>
	disconnect(): Promise<void>
}
export type RestoreContext = MongoContext & { redis: Redis; sql: TestSqlAdapter }
export class RestoreError extends DevtoolError {
	constructor(
		message: string,
		statusCode: number,
		public readonly id: string,
		public readonly completed: RestorePhase[],
		public readonly failedPhase: RestorePhase,
		public readonly outcomeUnknown = false
	) {
		super(message, statusCode)
	}
}

const emptyQty = (): Qty => ({ stocked_in_qty: 0, total_recall_tx: 0, total_return_tx: 0, shipped_out_qty: 0 })
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
	if (value && typeof value === 'object')
		return `{${Object.entries(value)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
			.join(',')}}`
	return JSON.stringify(value)
}
function normalize(tx: RedisTx): QuantitySummary {
	const result: QuantitySummary = {}
	const entries = Array.isArray(tx.changes) ? tx.changes : [{ mo_no: tx.mo_no!, size_ledger: tx.changes }]
	for (const { mo_no, size_ledger } of entries)
		for (const [size, quantities] of Object.entries(size_ledger)) {
			const target = ((result[mo_no] ??= {})[size] ??= emptyQty())
			for (const key of Object.keys(target) as (keyof Qty)[]) target[key] += quantities[key] ?? 0
		}
	for (const [mo, sizes] of Object.entries(result)) {
		for (const [size, values] of Object.entries(sizes))
			if (Object.values(values).every((value) => value === 0)) delete sizes[size]
		if (!Object.keys(sizes).length) delete result[mo]
	}
	return result
}
function summarize(epcs: EpcDoc[], tx: RedisTx): QuantitySummary {
	const result: QuantitySummary = {}
	for (const epc of epcs) {
		const target = ((result[epc.mo_no] ??= {})[epc.size_numcode] ??= emptyQty())
		if (tx.tx_type === 'stock_out') target.shipped_out_qty++
		else if (tx.tx_type === 'recall') target.total_recall_tx++
		else if ((epc.inbound_times ?? 0) > 1) target.total_return_tx++
		else target.stocked_in_qty++
	}
	return result
}
export async function listTransactions(redis: Redis, flow: StockFlow) {
	const list = await redis.lrange(`transactions:${flow}`, 0, -1)
	const rows: RedisTx[] = []
	const issues: string[] = []
	for (const [index, raw] of list.entries()) {
		const result = txSchema.safeParse(SuperJson.parse<unknown>(raw))
		if (!result.success || (result.data.tx_type === 'stock_out') !== (flow === 'outbound')) {
			issues.push(`Entry ${index + 1}: invalid ${flow} transaction snapshot`)
		} else rows.push(result.data)
	}
	return { rows, issues }
}

type Mutation = {
	collection: string
	filter: mongo.Document
	inc: Record<string, number>
	set?: mongo.Document
	moNo?: string
	historyPath?: string
	inventoryGuard?: mongo.Document
}
function mutations(tx: RedisTx, summary: QuantitySummary, po?: string): Mutation[] {
	const result: Mutation[] = []
	const poShipping: Record<string, number> = {}
	const outboundDaily: Record<string, number> = {}
	const historyPath = `transaction_history.${tx.id}`
	const historyGuard = { [historyPath]: { $exists: true }, [`${historyPath}.voided`]: { $ne: true } }
	const add = (target: Record<string, number>, key: string, amount: number) => {
		if (amount) target[key] = (target[key] ?? 0) + amount
	}
	const outbound = tx.tx_type === 'stock_out'
	for (const [moNo, sizes] of Object.entries(summary)) {
		const mo: Record<string, number> = {},
			audit: Record<string, number> = {},
			daily: Record<string, number> = {}
		for (const [size, q] of Object.entries(sizes)) {
			if (outbound) {
				add(mo, `size_ledger.${size}.shipped_out_qty`, -q.shipped_out_qty)
				add(audit, `size_ledger.${size}.shipped_out_qty`, -q.shipped_out_qty)
				add(daily, `shipping_progress.${moNo}.${size}`, -q.shipped_out_qty)
				add(poShipping, `shipping_progress.${size}.shipped_out_qty`, -q.shipped_out_qty)
			} else {
				for (const key of ['stocked_in_qty', 'total_return_tx', 'total_recall_tx'] as const) {
					add(mo, `size_ledger.${size}.${key}`, -q[key])
					add(daily, `size_ledger.${size}.${key}`, -q[key])
				}
				add(
					audit,
					`size_ledger.${size}.stocked_in_qty`,
					-(q.stocked_in_qty - q.total_recall_tx + q.total_return_tx)
				)
			}
		}
		if (outbound) Object.assign(outboundDaily, daily)
		else
			result.push({
				collection: 'daily_mo_inventory_ledger',
				filter: { mo_no: moNo, date: tx.tx_at.slice(0, 10), ...historyGuard },
				inc: daily,
				historyPath,
				set: { [`${historyPath}.voided`]: true }
			})
		if (Object.keys(mo).length) result.push({ collection: 'manufacturing_orders', filter: { mo_no: moNo }, inc: mo })
		result.push({
			collection: 'mo_inventory_audit',
			filter: { mo_no: moNo, year_month: tx.tx_at.slice(0, 7) },
			inc: audit,
			...(!outbound ? { moNo } : {})
		})
	}
	if (outbound) {
		result.unshift({
			collection: 'daily_po_shipping_progress',
			filter: { po, date: tx.tx_at.slice(0, 10), ...historyGuard },
			inc: outboundDaily,
			historyPath,
			set: { [`${historyPath}.voided`]: true }
		})
		result.push({ collection: 'purchase_orders', filter: { po }, inc: poShipping })
	}
	return result
}
function fieldValue(document: unknown, path: string): unknown {
	let value = document
	for (const part of path.split('.')) {
		if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined
		value = Reflect.get(value, part)
	}
	return value
}
async function checkTargets(context: MongoContext, changes: Mutation[], session?: mongo.ClientSession) {
	const issues: string[] = []
	for (const change of changes) {
		const doc = await context.db.collection(change.collection).findOne(change.filter, { session })
		if (!doc) {
			issues.push(`Missing ${change.collection} target: ${JSON.stringify(change.filter)}`)
			continue
		}
		for (const [path, delta] of Object.entries(change.inc)) {
			const value = fieldValue(doc, path)
			if (
				!(typeof value === 'number' && Number.isSafeInteger(value) && value + delta >= 0) &&
				!(value === undefined && delta > 0)
			)
				issues.push(`Invalid or insufficient counter: ${change.collection}.${path}`)
		}
		if (change.historyPath) {
			const history = fieldValue(doc, change.historyPath)
			if (
				!history ||
				typeof history !== 'object' ||
				Array.isArray(history) ||
				Reflect.get(history, 'voided') === true
			)
				issues.push(`Missing or voided Mongo transaction history: ${change.collection}`)
		}
		if (change.collection === 'manufacturing_orders') {
			const guard: mongo.Document = {}
			for (const size of new Set(Object.keys(change.inc).map((path) => path.split('.')[1]))) {
				const after = (field: keyof Qty) => {
					const path = `size_ledger.${size}.${field}`
					const value = fieldValue(doc, path)
					guard[path] = value === undefined ? { $exists: false } : value
					return (value === undefined ? 0 : typeof value === 'number' ? value : NaN) + (change.inc[path] ?? 0)
				}
				const stocked = after('stocked_in_qty'),
					returned = after('total_return_tx')
				const recalled = after('total_recall_tx'),
					shipped = after('shipped_out_qty')
				const orderPath = `size_ledger.${size}.order_qty`
				const capacity = fieldValue(doc, orderPath)
				guard[orderPath] = capacity
				const effective = stocked + returned - recalled
				if (
					![stocked, returned, recalled, shipped, effective, capacity].every(
						(value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
					) ||
					typeof capacity !== 'number' ||
					shipped > effective ||
					effective > capacity
				)
					issues.push(`Manufacturing-order quantity/capacity invariant failed: ${size}`)
			}
			change.inventoryGuard = guard
		}
	}
	return issues
}
async function inspect(
	context: RestoreContext,
	request: { flow: StockFlow; id: string },
	session?: mongo.ClientSession
) {
	pathKey.parse(request.id)
	const key = `transactions:${request.flow}`
	const list = await context.redis.lrange(key, 0, -1)
	const matches = list.flatMap((raw) => {
		const parsed = txSchema.safeParse(SuperJson.parse<unknown>(raw))
		return parsed.success && parsed.data.id === request.id ? [{ tx: parsed.data, raw }] : []
	})
	if (!matches.length) throw new DevtoolError('Transaction not found or snapshot is invalid', 404)
	if (matches.length !== 1) throw new DevtoolError('Duplicate transaction snapshots; manual inspection required', 409)
	const { tx, raw } = matches[0]
	if ((tx.tx_type === 'stock_out') !== (request.flow === 'outbound'))
		throw new DevtoolError('Transaction flow mismatch', 409)
	const documents = await context.db.collection('finished_goods_epcs').find({ last_tx: tx.id }, { session }).toArray()
	const epcs = z.array(epcSchema).parse(documents)
	const expectedStatus = tx.tx_type === 'stock_out' ? 'shipped' : tx.tx_type === 'recall' ? 'recalled' : 'instock'
	const snapshotSummary = normalize(tx),
		persistedSummary = summarize(epcs, tx)
	const issues: string[] = []
	if (tx.voided) issues.push('Transaction was already voided')
	if (!epcs.length || canonical(snapshotSummary) !== canonical(persistedSummary))
		issues.push('Persisted EPC quantities do not match Redis snapshot')
	if (new Set(epcs.map((item) => item.epc)).size !== epcs.length) issues.push('Duplicate persisted EPCs')
	if (epcs.some((item) => item.last_tx !== tx.id || item.deleted || item.status !== expectedStatus))
		issues.push('Persisted EPC ownership/status changed')
	if (tx.tx_type === 'recall' && epcs.some((item) => !['scanning', 'instock'].includes(item.previous_status)))
		issues.push('EPC status prior to recall is unknown')
	const po = tx.po ?? epcs[0]?.po
	if (tx.tx_type === 'stock_out' && (!po || epcs.some((item) => item.po !== po)))
		issues.push('Outbound PO is missing or inconsistent')
	const changes = mutations(tx, persistedSummary, po)
	issues.push(...(await checkTargets(context, changes, session)))
	const fingerprint = createHash('sha256')
		.update(
			canonical({
				database: context.db.databaseName,
				flow: request.flow,
				raw,
				epcs: [...epcs].sort((a, b) => a.epc.localeCompare(b.epc)),
				persistedSummary
			})
		)
		.digest('hex')
	const preview: RestorePreview = {
		id: tx.id,
		flow: request.flow,
		database: context.db.databaseName,
		txType: tx.tx_type,
		epcCount: epcs.length,
		reversible: issues.length === 0,
		fingerprint,
		snapshotSummary,
		persistedSummary,
		issues
	}
	return { tx, raw, key, epcs, changes, preview }
}
export async function previewRestore(
	context: RestoreContext,
	request: { flow: StockFlow; id: string }
): Promise<RestorePreview> {
	return (await inspect(context, request)).preview
}

async function restoreMongo(
	context: RestoreContext,
	state: Awaited<ReturnType<typeof inspect>>,
	session: mongo.ClientSession
) {
	const { tx, epcs, changes } = state
	const collection = context.db.collection('finished_goods_epcs')
	const updateEpcs = async (rows: EpcDoc[], update: mongo.UpdateFilter<mongo.Document>) => {
		if (!rows.length) return
		const result = await collection.updateMany(
			{
				epc: { $in: rows.map((item) => item.epc) },
				last_tx: tx.id,
				deleted: false,
				status: rows[0].status,
				...(tx.tx_type === 'recall' ? { previous_status: rows[0].previous_status } : {})
			},
			update,
			{ session }
		)
		if (result.matchedCount !== rows.length) throw new DevtoolError('EPC ownership changed during restoration', 409)
	}
	if (tx.tx_type === 'stock_out') {
		await updateEpcs(epcs, { $set: { status: 'scanning', scannable: true }, $unset: { po: '', outbound_at: '' } })
	} else if (tx.tx_type === 'recall') {
		for (const status of ['scanning', 'instock'])
			await updateEpcs(
				epcs.filter((item) => item.previous_status === status),
				{
					$set: { status },
					$unset: { recalled_at: '', previous_status: '' }
				}
			)
	} else {
		await updateEpcs(
			epcs.filter((item) => (item.inbound_times ?? 0) <= 1),
			{
				$set: { status: 'scanning', inbound_times: 0 },
				$unset: { inbound_at: '', storage_location: '', assembly_line: '', returned_at: '', recalled_at: '' }
			}
		)
		await updateEpcs(
			epcs.filter((item) => (item.inbound_times ?? 0) > 1),
			{
				$set: { status: 'recalled' },
				$inc: { inbound_times: -1 },
				$unset: { storage_location: '', assembly_line: '', returned_at: '' }
			}
		)
	}
	for (const change of changes) {
		const constraints = Object.fromEntries(
			Object.entries(change.inc)
				.filter(([, delta]) => delta < 0)
				.map(([path, delta]) => [path, { $gte: -delta }])
		)
		const set = { ...change.set }
		if (change.moNo)
			set.storage_locations = await collection.distinct(
				'storage_location',
				{
					mo_no: change.moNo,
					deleted: false,
					scannable: true,
					status: 'instock'
				},
				{ session }
			)
		const result = await context.db.collection(change.collection).updateOne(
			{ ...change.filter, ...constraints, ...change.inventoryGuard },
			{
				...(Object.keys(change.inc).length ? { $inc: change.inc } : {}),
				...(Object.keys(set).length ? { $set: set } : {})
			},
			{ session }
		)
		if (result.matchedCount !== 1) throw new DevtoolError(`Ledger target changed: ${change.collection}`, 409)
	}
}

const voidSnapshotLua = `
local found = -1
for i = 0, redis.call('LLEN', KEYS[1]) - 1 do
  if redis.call('LINDEX', KEYS[1], i) == ARGV[1] then
    if found ~= -1 then return 0 end
    found = i
  end
end
if found == -1 then return 0 end
redis.call('LSET', KEYS[1], found, ARGV[2])
return 1
`
let restoring = false
export async function executeRestore(
	context: RestoreContext,
	request: { flow: StockFlow; id: string; fingerprint: string }
): Promise<RestoreResult> {
	if (restoring) throw new DevtoolError('Another restoration is running', 409)
	restoring = true
	const completed: RestorePhase[] = []
	let phase: RestorePhase = 'preflight'
	try {
		const state = await inspect(context, request)
		const verify = (current: typeof state) => {
			if (!current.preview.reversible || current.preview.fingerprint !== request.fingerprint)
				throw new DevtoolError(current.preview.issues.join('; ') || 'Transaction changed; inspect it again', 409)
		}
		verify(state)
		const sqlEpcs =
			state.tx.tx_type === 'recall'
				? []
				: state.epcs
						.filter((item) => state.tx.tx_type === 'stock_out' || (item.inbound_times ?? 0) <= 1)
						.map((item) => item.epc)
		if (sqlEpcs.length) await context.sql.connect()
		completed.push('preflight')
		phase = 'mongo'
		const session = context.client.startSession()
		try {
			await session.withTransaction(async () => {
				const fresh = await inspect(context, request, session)
				verify(fresh)
				await restoreMongo(context, fresh, session)
			})
		} finally {
			await session.endSession()
		}
		completed.push('mongo')
		phase = 'mssql'
		if (sqlEpcs.length) await context.sql.deleteReaderRecords(sqlEpcs, request.flow === 'outbound' ? '103' : '101')
		completed.push('mssql')
		phase = 'redis'
		const marked = await context.redis.eval(
			voidSnapshotLua,
			1,
			state.key,
			state.raw,
			SuperJson.stringify({ ...state.tx, voided: true })
		)
		if (marked !== 1) throw new DevtoolError('Redis snapshot changed; Mongo/MSSQL restoration already completed', 409)
		completed.push('redis')
		return { id: request.id, epcCount: state.epcs.length, completed, voided: true }
	} catch (error) {
		const status = error instanceof DevtoolError ? error.statusCode : 502
		const message =
			error instanceof DevtoolError ? error.message : `Restoration failed at ${phase}; inspect server diagnostics`
		if (!(error instanceof DevtoolError))
			console.error(
				`Restore ${request.id} failed at ${phase}`,
				error instanceof Error ? error.name : 'Unknown error'
			)
		throw new RestoreError(
			message,
			status,
			request.id,
			[...completed],
			phase,
			phase === 'mssql' || (phase !== 'preflight' && !(error instanceof DevtoolError))
		)
	} finally {
		restoring = false
	}
}

export function createRedis(env: NodeJS.ProcessEnv = process.env): Redis {
	const port = Number(env.REDIS_PORT || 6379),
		db = Number(env.REDIS_DB || 0)
	if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(db) || db < 0)
		throw new DevtoolError('Invalid Redis port or database configuration')
	const redis = new Redis({
		host: env.REDIS_HOST || '127.0.0.1',
		port,
		db,
		password: env.REDIS_PASSWORD,
		lazyConnect: true,
		connectTimeout: 5000,
		maxRetriesPerRequest: 1,
		retryStrategy: () => null
	})
	redis.on('error', () => console.error('RFID devtool: Redis connection failed'))
	return redis
}
export function createTestSql(env: NodeJS.ProcessEnv = process.env): TestSqlAdapter {
	let pool: mssql.ConnectionPool | undefined
	return {
		async connect() {
			pool = new mssql.ConnectionPool(migrationMssqlConfig(TEST_MSSQL_HOST, env))
			pool.on('error', () => console.error('RFID devtool: MSSQL test connection failed'))
			await pool.connect()
		},
		async deleteReaderRecords(epcs, station) {
			if (!pool?.connected) throw new DevtoolError('MSSQL test pool is not connected', 502)
			await pool
				.request()
				.input('epcs', mssql.NVarChar(mssql.MAX), JSON.stringify(epcs))
				.input('station', mssql.NVarChar(3), station).query(`DELETE FROM DV_DATA_LAKE.dbo.dv_InvRFIDrecorddet
					WHERE EPC_Code IN (SELECT value FROM OPENJSON(@epcs))
					AND RIGHT(stationNO, 3) = @station`)
		},
		async disconnect() {
			if (pool) await pool.close()
		}
	}
}
