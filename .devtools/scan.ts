import { z } from 'zod'
import { DevtoolError, parseSettings, type DevtoolSettings } from './config'
import type { MongoContext } from './mongo'
import {
	buildReaderPayload,
	epcsSchema,
	flowSchema,
	readerEndpoint,
	validateDevice,
	type DeviceKey,
	type StockFlow
} from './rfid'

type EpcSampleItem = {
	epc: string
	factory_shoes_style?: string | null
	color_sn?: string | null
	size_numcode?: string | null
}

export type EpcSample = {
	flow: StockFlow
	moNo: string
	sizeNumcode?: string
	database: string
	requested: number
	actual: number
	source: string
	epcs: string[]
	items: EpcSampleItem[]
}
export const optionSchema = z.object({
	flow: flowSchema,
	moNo: z.string().trim().min(1),
	stockStatus: z.enum(['new', 'instock', 'recalled', 'deleted']).optional(),
	received: z.boolean().optional()
})
export const sampleSchema = optionSchema.extend({
	sizeNumcode: z.string().trim().optional(),
	factoryShoesStyle: z.string().trim().optional(),
	colorSn: z.string().trim().optional(),
	limit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
})
export const sendSchema = z.object({
	flow: flowSchema,
	deviceKey: z.string(),
	moNo: z.string().trim().min(1),
	epcs: epcsSchema
})

export async function listMos(context: MongoContext, now = new Date()) {
	const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
	const rows = await context.db
		.collection('manufacturing_orders')
		.find(
			{ brand_name: 'UGG' },
			{ projection: { _id: 0, mo_no: 1, factory_shoes_style: 1, color_sn: 1, size_ledger: 1 } }
		)
		.toArray()
	const orders = rows
		.filter((row) => typeof row.mo_no === 'string' && row.mo_no.trim())
		.map((row) => ({
			moNo: typeof row.mo_no === 'string' ? row.mo_no : '',
			style: typeof row.factory_shoes_style === 'string' ? row.factory_shoes_style : '',
			color: typeof row.color_sn === 'string' ? row.color_sn : '',
			sizes:
				row.size_ledger && typeof row.size_ledger === 'object' && !Array.isArray(row.size_ledger)
					? Object.keys(row.size_ledger).sort()
					: []
		}))
		.sort((a, b) => a.moNo.localeCompare(b.moNo))
	return { yearMonth, mos: orders.map((order) => order.moNo), orders }
}

async function validateMo(context: MongoContext, moNo: string, _now: Date) {
	const mos = await context.db.collection('manufacturing_orders').distinct('mo_no', { brand_name: 'UGG', mo_no: moNo })
	if (!mos.includes(moNo)) throw new DevtoolError('MO is not present in UGG manufacturing orders', 409)
}

function matchingEpcs(
	request: z.infer<typeof optionSchema> & {
		sizeNumcode?: string
		factoryShoesStyle?: string
		colorSn?: string
	}
) {
	const status = request.stockStatus ?? (request.flow === 'inbound' && !request.received ? 'new' : 'instock')
	const missing = status === 'new'
	return {
		source: missing ? 'finished_goods_epcs_match' : 'finished_goods_epcs',
		stages: [
			{
				$match: {
					mo_no: request.moNo,
					...(request.sizeNumcode ? { size_numcode: request.sizeNumcode } : {}),
					...(request.factoryShoesStyle ? { factory_shoes_style: request.factoryShoesStyle } : {}),
					...(request.colorSn ? { color_sn: request.colorSn } : {}),
					...(status === 'deleted' ? { deleted: true } : !missing ? { status, scannable: true } : {}),
					epc: { $type: 'string', $regex: /\S/ }
				}
			},
			{
				$project: {
					epc: { $trim: { input: '$epc' } },
					factory_shoes_style: 1,
					color_sn: 1,
					size_numcode: 1
				}
			},
			{
				$group: {
					_id: '$epc',
					factory_shoes_style: { $first: '$factory_shoes_style' },
					color_sn: { $first: '$color_sn' },
					size_numcode: { $first: '$size_numcode' }
				}
			},
			...(missing
				? [
						{
							$lookup: {
								from: 'finished_goods_epcs',
								localField: '_id',
								foreignField: 'epc',
								pipeline: [{ $limit: 1 }],
								as: 'existing'
							}
						},
						{ $match: { 'existing.0': { $exists: false } } }
					]
				: [])
		]
	}
}

export async function listEpcOptions(context: MongoContext, input: z.infer<typeof optionSchema>, now = new Date()) {
	const request = optionSchema.parse(input)
	await validateMo(context, request.moNo, now)
	const { source, stages } = matchingEpcs(request)
	const rows = await context.db
		.collection(source)
		.aggregate<{ _id: { style?: unknown; color?: unknown } }>([
			...stages,
			{ $group: { _id: { style: '$factory_shoes_style', color: '$color_sn' } } }
		])
		.toArray()
	const pairs = rows
		.map(({ _id }) => ({
			style: typeof _id.style === 'string' ? _id.style : '',
			color: typeof _id.color === 'string' ? _id.color : ''
		}))
		.filter(({ style, color }) => style.trim() || color.trim())
		.sort((a, b) => a.style.localeCompare(b.style) || a.color.localeCompare(b.color))
	return { pairs }
}

export async function sampleEpcs(
	context: MongoContext,
	input: z.infer<typeof sampleSchema>,
	now = new Date()
): Promise<EpcSample> {
	const request = sampleSchema.parse(input)
	await validateMo(context, request.moNo, now)
	const { source, stages } = matchingEpcs(request)
	const rows = await context.db
		.collection(source)
		.aggregate<EpcSampleItem>([
			...stages,
			{ $sample: { size: request.limit } },
			{ $project: { _id: 0, epc: '$_id', factory_shoes_style: 1, color_sn: 1, size_numcode: 1 } }
		])
		.toArray()
	const epcs = rows.map((row) => row.epc)
	return {
		flow: request.flow,
		moNo: request.moNo,
		...(request.sizeNumcode ? { sizeNumcode: request.sizeNumcode } : {}),
		database: context.db.databaseName,
		requested: request.limit,
		actual: epcs.length,
		source,
		epcs,
		items: rows
	}
}

export class UpstreamError extends DevtoolError {
	constructor(
		message: string,
		statusCode: number,
		public readonly upstreamStatus?: number,
		public readonly response?: unknown,
		public readonly outcomeUnknown = false
	) {
		super(message, statusCode)
	}
}

async function readResponse(response: Response): Promise<unknown> {
	if (!response.body) return ''
	const reader = response.body.getReader()
	const chunks: Uint8Array[] = []
	let size = 0
	try {
		while (true) {
			const { value, done } = await reader.read()
			if (done) break
			size += value.byteLength
			if (size > 1024 * 1024)
				throw new UpstreamError(
					'API response exceeds 1 MiB; request outcome unknown',
					502,
					response.status,
					undefined,
					true
				)
			chunks.push(value)
		}
	} finally {
		await reader.cancel()
	}
	const text = Buffer.concat(chunks).toString('utf8')
	try {
		return JSON.parse(text)
	} catch {
		return text
	}
}

export async function sendEpcs(
	input: {
		settings: DevtoolSettings
		flow: StockFlow
		deviceKey: DeviceKey
		moNo: string
		epcs: string[]
	},
	fetchImpl: typeof fetch = fetch
) {
	const settings = parseSettings(input.settings)
	const request = sendSchema.parse(input)
	const device = validateDevice(request.deviceKey, request.flow)
	try {
		const response = await fetchImpl(readerEndpoint(settings.apiBaseUrl, request.flow), {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(buildReaderPayload(device, request.epcs)),
			signal: AbortSignal.timeout(15000),
			redirect: 'manual'
		})
		const body = await readResponse(response)
		if (!response.ok) throw new UpstreamError(`API returned HTTP ${response.status}`, 502, response.status, body)
		return { accepted: true as const, upstreamStatus: response.status, response: body }
	} catch (error) {
		if (error instanceof UpstreamError) throw error
		const timeout =
			typeof error === 'object' &&
			error !== null &&
			'name' in error &&
			(error.name === 'TimeoutError' || error.name === 'AbortError')
		throw new UpstreamError(
			timeout
				? 'API timeout; request outcome unknown. Check the backend before resending.'
				: 'API connection interrupted; request outcome unknown. Check the backend before resending.',
			timeout ? 504 : 502,
			undefined,
			undefined,
			true
		)
	}
}
