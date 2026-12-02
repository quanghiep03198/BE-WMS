import { mongo } from 'mongoose'
import { DEFAULT_SETTINGS } from '../config'
import { listMos, sampleEpcs, sendEpcs } from '../scan'

const client = new mongo.MongoClient('mongodb://127.0.0.1')
const context = { client, db: client.db('fixture') }
const date = new Date(2026, 11, 2)

afterEach(() => jest.restoreAllMocks())

it('selects distinct valid MOs only from the current audit month', async () => {
	const distinct = jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO2', '', 'MO1', 'MO2'])
	expect(await listMos(context, date)).toEqual({ yearMonth: '2026-12', mos: ['MO1', 'MO2'] })
	expect(distinct).toHaveBeenCalledWith('mo_no', { year_month: '2026-12' })
})

it.each(['inbound', 'outbound'] as const)(
	'deduplicates before randomly sampling %s EPCs and returns actual count',
	async (flow) => {
		jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
		const aggregate = jest.spyOn(mongo.Collection.prototype, 'aggregate')
		const cursor = context.db.collection('fixture').aggregate()
		jest.spyOn(cursor, 'toArray').mockResolvedValue([{ epc: 'A' }, { epc: 'B' }, { epc: 'C' }])
		aggregate.mockReturnValue(cursor)
		const sample = await sampleEpcs(context, { flow, moNo: 'MO1', limit: 10 }, date)
		expect(sample).toMatchObject({ requested: 10, actual: 3, epcs: ['A', 'B', 'C'], database: 'fixture' })
		const pipeline = aggregate.mock.calls.at(-1)?.[0]
		expect(pipeline).toEqual([
			{
				$match: {
					mo_no: 'MO1',
					...(flow === 'outbound' ? { status: 'instock' } : {}),
					epc: { $type: 'string', $regex: /\S/ }
				}
			},
			{ $project: { epc: { $trim: { input: '$epc' } } } },
			{ $group: { _id: '$epc' } },
			{ $sample: { size: 10 } },
			{ $project: { _id: 0, epc: '$_id' } }
		])
	}
)

it('returns zero results without inventing EPCs and rejects stale MO or invalid limits', async () => {
	jest.spyOn(mongo.Collection.prototype, 'distinct').mockResolvedValue(['MO1'])
	const cursor = context.db.collection('fixture').aggregate()
	jest.spyOn(cursor, 'toArray').mockResolvedValue([])
	jest.spyOn(mongo.Collection.prototype, 'aggregate').mockReturnValue(cursor)
	expect(await sampleEpcs(context, { flow: 'inbound', moNo: 'MO1', limit: 10 }, date)).toMatchObject({
		actual: 0,
		epcs: []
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
