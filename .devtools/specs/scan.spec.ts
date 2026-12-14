import { mongo } from 'mongoose'
import { DEFAULT_SETTINGS } from '../config'
import { listEpcOptions, listMos, sampleEpcs, sampleSchema, sendEpcs } from '../scan'

const client = new mongo.MongoClient('mongodb://127.0.0.1')
const context = { client, db: client.db('fixture') }
const date = new Date(2026, 11, 2)

afterEach(() => jest.restoreAllMocks())

it('lists only UGG manufacturing orders with their style, color and size ledger keys', async () => {
	const cursor = context.db.collection('fixture').find()
	jest
		.spyOn(cursor, 'toArray')
		.mockResolvedValue([
			{
				_id: new mongo.ObjectId(),
				mo_no: 'MO1',
				factory_shoes_style: 'STYLE',
				color_sn: 'RED',
				size_ledger: { '08': {}, '09': {} }
			}
		])
	const find = jest.spyOn(mongo.Collection.prototype, 'find').mockReturnValue(cursor)
	expect(await listMos(context, date)).toMatchObject({
		mos: ['MO1'],
		orders: [{ moNo: 'MO1', style: 'STYLE', color: 'RED', sizes: ['08', '09'] }]
	})
	expect(find).toHaveBeenCalledWith({ brand_name: 'UGG' }, expect.anything())
})

it.each(['inbound', 'outbound'] as const)(
	'samples deleted EPCs in %s without status or scannable restrictions',
	async (flow) => {
		const distinct = jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
		const cursor = context.db.collection('fixture').aggregate()
		jest.spyOn(cursor, 'toArray').mockResolvedValue([])
		const aggregate = jest.spyOn(mongo.Collection.prototype, 'aggregate').mockReturnValue(cursor)
		const result = await sampleEpcs(
			context,
			sampleSchema.parse({ flow, moNo: 'MO1', limit: 10, stockStatus: 'deleted' }),
			date
		)
		expect(result.source).toBe('finished_goods_epcs')
		expect(distinct).toHaveBeenCalledWith('mo_no', { brand_name: 'UGG', mo_no: 'MO1' })
		expect(aggregate.mock.calls.at(-1)?.[0]?.[0]).toEqual({
			$match: { mo_no: 'MO1', deleted: true, epc: { $type: 'string', $regex: /\S/ } }
		})
	}
)

it.each(['inbound', 'outbound'] as const)('uses the requested EPC status for %s', async (flow) => {
	jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
	const cursor = context.db.collection('fixture').aggregate()
	jest.spyOn(cursor, 'toArray').mockResolvedValue([])
	const aggregate = jest.spyOn(mongo.Collection.prototype, 'aggregate').mockReturnValue(cursor)
	for (const stockStatus of ['new', 'instock', 'recalled'] as const) {
		const result = await sampleEpcs(context, { flow, moNo: 'MO1', limit: 10, stockStatus }, date)
		const stages = aggregate.mock.calls.at(-1)?.[0] ?? []
		expect(result.source).toBe(stockStatus === 'new' ? 'finished_goods_epcs_match' : 'finished_goods_epcs')
		if (stockStatus === 'new') {
			expect(stages).toContainEqual({ $match: { 'existing.0': { $exists: false } } })
			expect(stages[0].$match).not.toHaveProperty('scannable')
		} else {
			expect(stages[0].$match).toMatchObject({ status: stockStatus, scannable: true })
			expect(stages.some((stage) => '$lookup' in stage)).toBe(false)
		}
	}
})

it.each(['inbound', 'outbound'] as const)('filters %s samples by selected status, style and color', async (flow) => {
	jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
	const cursor = context.db.collection('fixture').aggregate()
	jest.spyOn(cursor, 'toArray').mockResolvedValue([])
	const aggregate = jest.spyOn(mongo.Collection.prototype, 'aggregate').mockReturnValue(cursor)
	await sampleEpcs(
		context,
		sampleSchema.parse({
			flow,
			moNo: 'MO1',
			limit: 10,
			stockStatus: 'recalled',
			factoryShoesStyle: 'STYLE',
			colorSn: 'RED'
		}),
		date
	)
	expect(aggregate.mock.calls.at(-1)?.[0]?.[0]).toEqual({
		$match: {
			mo_no: 'MO1',
			factory_shoes_style: 'STYLE',
			color_sn: 'RED',
			status: 'recalled',
			scannable: true,
			epc: { $type: 'string', $regex: /\S/ }
		}
	})
})

it('returns distinct sorted style and color pairs for the selected MO and status', async () => {
	jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
	const cursor = context.db.collection('fixture').aggregate()
	jest
		.spyOn(cursor, 'toArray')
		.mockResolvedValue([{ _id: { style: 'B', color: 'BLUE' } }, { _id: { style: 'A', color: 'RED' } }])
	const aggregate = jest.spyOn(mongo.Collection.prototype, 'aggregate').mockReturnValue(cursor)
	expect(await listEpcOptions(context, { flow: 'outbound', moNo: 'MO1', stockStatus: 'instock' }, date)).toEqual({
		pairs: [
			{ style: 'A', color: 'RED' },
			{ style: 'B', color: 'BLUE' }
		]
	})
	expect(aggregate.mock.calls.at(-1)?.[0]?.[0]).toMatchObject({
		$match: { mo_no: 'MO1', status: 'instock', scannable: true }
	})
})

it.each([
	{ received: true, source: 'finished_goods_epcs' },
	{ received: false, source: 'finished_goods_epcs_match' }
])('uses the correct inbound EPC source when received=$received', async ({ received, source }) => {
	jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
	const cursor = context.db.collection('fixture').aggregate()
	jest.spyOn(cursor, 'toArray').mockResolvedValue([])
	const aggregate = jest.spyOn(mongo.Collection.prototype, 'aggregate').mockReturnValue(cursor)
	const collection = jest.spyOn(context.db, 'collection')

	const result = await sampleEpcs(
		context,
		sampleSchema.parse({ flow: 'inbound', moNo: 'MO1', limit: 10, received }),
		date
	)
	expect(result.source).toBe(source)
	expect(collection).toHaveBeenCalledWith(source)
	const pipeline = aggregate.mock.calls.at(-1)?.[0] ?? []
	const lookupIndex = pipeline.findIndex((stage) => '$lookup' in stage)
	if (received) {
		expect(lookupIndex).toBe(-1)
	} else {
		expect(pipeline[lookupIndex]).toEqual({
			$lookup: {
				from: 'finished_goods_epcs',
				localField: '_id',
				foreignField: 'epc',
				pipeline: [{ $limit: 1 }],
				as: 'existing'
			}
		})
		expect(pipeline[lookupIndex + 1]).toEqual({ $match: { 'existing.0': { $exists: false } } })
		expect(lookupIndex).toBeLessThan(pipeline.findIndex((stage) => '$sample' in stage))
	}
})

it.each(['inbound', 'outbound'] as const)(
	'deduplicates before randomly sampling %s EPCs and returns actual count',
	async (flow) => {
		jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
		const aggregate = jest.spyOn(mongo.Collection.prototype, 'aggregate')
		const cursor = context.db.collection('fixture').aggregate()
		const items = [
			{ epc: 'A', factory_shoes_style: 'STYLE1', color_sn: 'RED', size_numcode: '08.5' },
			{ epc: 'B', factory_shoes_style: 'STYLE2', color_sn: 'BLUE', size_numcode: '09' },
			{ epc: 'C', factory_shoes_style: 'STYLE2', color_sn: 'BLUE', size_numcode: '10' }
		]
		jest.spyOn(cursor, 'toArray').mockResolvedValue(items)
		aggregate.mockReturnValue(cursor)
		const sample = await sampleEpcs(context, { flow, moNo: 'MO1', limit: 10 }, date)
		expect(sample).toMatchObject({ requested: 10, actual: 3, epcs: ['A', 'B', 'C'], items, database: 'fixture' })
		const pipeline = aggregate.mock.calls.at(-1)?.[0]
		expect(pipeline).toEqual([
			{
				$match: {
					mo_no: 'MO1',
					...(flow === 'outbound' ? { status: 'instock', scannable: true } : {}),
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
			...(flow === 'inbound'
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
				: []),
			{ $sample: { size: 10 } },
			{ $project: { _id: 0, epc: '$_id', factory_shoes_style: 1, color_sn: 1, size_numcode: 1 } }
		])
	}
)

it.each(['inbound', 'outbound'] as const)('filters %s EPCs by the exact trimmed size', async (flow) => {
	jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
	const cursor = context.db.collection('fixture').aggregate()
	jest.spyOn(cursor, 'toArray').mockResolvedValue([])
	const aggregate = jest.spyOn(mongo.Collection.prototype, 'aggregate').mockReturnValue(cursor)

	const sample = await sampleEpcs(
		context,
		sampleSchema.parse({ flow, moNo: 'MO1', limit: 10, sizeNumcode: '  08.5  ' }),
		date
	)

	expect(sample).toMatchObject({ sizeNumcode: '08.5' })
	expect(aggregate.mock.calls.at(-1)?.[0]?.[0]).toEqual({
		$match: {
			mo_no: 'MO1',
			size_numcode: '08.5',
			...(flow === 'outbound' ? { status: 'instock', scannable: true } : {}),
			epc: { $type: 'string', $regex: /\S/ }
		}
	})
})

it('treats a blank size as no size filter', async () => {
	jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
	const cursor = context.db.collection('fixture').aggregate()
	jest.spyOn(cursor, 'toArray').mockResolvedValue([])
	const aggregate = jest.spyOn(mongo.Collection.prototype, 'aggregate').mockReturnValue(cursor)

	await sampleEpcs(context, sampleSchema.parse({ flow: 'inbound', moNo: 'MO1', limit: 10, sizeNumcode: '  ' }), date)

	expect(aggregate.mock.calls.at(-1)?.[0]?.[0]).toEqual({
		$match: { mo_no: 'MO1', epc: { $type: 'string', $regex: /\S/ } }
	})
})

it('returns zero results without inventing EPCs and rejects stale MO or invalid limits', async () => {
	jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
	const cursor = context.db.collection('fixture').aggregate()
	jest.spyOn(cursor, 'toArray').mockResolvedValue([])
	jest.spyOn(mongo.Collection.prototype, 'aggregate').mockReturnValue(cursor)
	expect(await sampleEpcs(context, { flow: 'inbound', moNo: 'MO1', limit: 10 }, date)).toMatchObject({
		actual: 0,
		epcs: [],
		items: []
	})
	await expect(sampleEpcs(context, { flow: 'inbound', moNo: 'OLD', limit: 10 }, date)).rejects.toThrow()
	for (const limit of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
		await expect(sampleEpcs(context, { flow: 'inbound', moNo: 'MO1', limit }, date)).rejects.toThrow()
})

const request = {
	settings: DEFAULT_SETTINGS,
	flow: 'inbound' as const,
	deviceKey: 'GL4_101' as const,
	moNo: 'MO1',
	epcs: ['A', 'B']
}

it('forwards exactly the displayed list once and reports acceptance, not inventory commitment', async () => {
	const fetcher = jest
		.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
		.mockResolvedValue(new Response('{"jobId":"123"}', { status: 201 }))
	expect(await sendEpcs(request, fetcher)).toEqual({ accepted: true, upstreamStatus: 201, response: { jobId: '123' } })
	expect(fetcher).toHaveBeenCalledTimes(1)
	const [url, options] = fetcher.mock.calls[0]
	expect(url).toBe('http://localhost:3001/api/rfid/inbound/post-data')
	expect(JSON.parse(String(options?.body)).data.tagList.map((tag: { epc: string }) => tag.epc)).toEqual(['A', 'B'])
	await expect(sendEpcs({ ...request, deviceKey: 'GL4_103' }, fetcher)).rejects.toThrow()
	expect(fetcher).toHaveBeenCalledTimes(1)
})

it('preserves non-JSON upstream failures without retry', async () => {
	const fetcher = jest
		.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
		.mockResolvedValue(new Response('rate limited', { status: 429 }))
	await expect(sendEpcs(request, fetcher)).rejects.toMatchObject({
		statusCode: 502,
		upstreamStatus: 429,
		response: 'rate limited'
	})
	expect(fetcher).toHaveBeenCalledTimes(1)
})

it('reports timeout as unknown outcome without retry', async () => {
	const fetcher = jest
		.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
		.mockRejectedValue(new DOMException('timeout', 'TimeoutError'))
	await expect(sendEpcs(request, fetcher)).rejects.toMatchObject({ statusCode: 504, outcomeUnknown: true })
	expect(fetcher).toHaveBeenCalledTimes(1)
})
