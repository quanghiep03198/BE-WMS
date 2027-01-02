import mongoose from 'mongoose'
import { randomUUID } from 'node:crypto'

import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcDocument,
	FinishedGoodsEpcModel,
	FinishedGoodsEpcSchema
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { GetArchivedEpcSpecsHandler } from './get-archived-epc-specs.handler'

describe('GetArchivedEpcSpecsHandler', () => {
	it('matches deleted EPCs with zero or missing inbound counts', async () => {
		const exec = jest.fn().mockResolvedValue([])
		const hint = jest.fn().mockReturnValue({ exec })
		const aggregateWithDeleted = jest.fn().mockReturnValue({ hint })
		const handler = new GetArchivedEpcSpecsHandler({ aggregateWithDeleted } as never)

		await handler.execute()

		expect(aggregateWithDeleted.mock.calls[0][0][0].$match.$or[0]).toEqual({
			deleted: true,
			inbound_times: { $in: [0, null] },
			inbound_at: null,
			storage_location: null
		})
	})
})

const uri = process.env.ARCHIVED_EPC_SPECS_TEST_MONGO_URI

;(uri ? describe : describe.skip)('GetArchivedEpcSpecsHandler on local MongoDB', () => {
	let connection: mongoose.Connection
	let handler: GetArchivedEpcSpecsHandler

	beforeAll(async () => {
		const parsed = new URL(uri)
		if (parsed.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
			throw new Error('ARCHIVED_EPC_SPECS_TEST_MONGO_URI must point to a local MongoDB server')
		}
		connection = await mongoose
			.createConnection(uri, { dbName: `archived_epc_specs_${randomUUID().replaceAll('-', '')}_test` })
			.asPromise()
		const epcs = connection.model<FinishedGoodsEpcDocument, FinishedGoodsEpcModel>(
			FinishedGoodsEpc.name,
			FinishedGoodsEpcSchema
		)
		await epcs.collection.createIndex(
			{ scannable: 1, deleted: 1, mo_no: 1, factory_shoes_style: 1, size_numcode: 1 },
			{ name: 'idx_group_mo_style_size' }
		)
		const base = { scannable: true, factory_shoes_style: 'STYLE', color_sn: 'RED', mo_no: 'MO-1' }
		await epcs.collection.insertMany([
			{ ...base, epc: '01', size_numcode: '01', deleted: true, inbound_times: 0 },
			{ ...base, epc: '02', size_numcode: '02', deleted: true, inbound_times: null },
			{ ...base, epc: '03', size_numcode: '03', deleted: true },
			{
				...base,
				epc: '04',
				size_numcode: '04',
				deleted: false,
				inbound_times: 1,
				status: FinishedGoodsEpcStatus.IN_STOCK
			},
			{
				...base,
				epc: '05',
				size_numcode: '05',
				deleted: true,
				inbound_times: 1,
				status: FinishedGoodsEpcStatus.SCANNING
			},
			{ ...base, epc: '06', size_numcode: '06', deleted: false, inbound_times: 0 }
		])
		handler = new GetArchivedEpcSpecsHandler(epcs)
	})

	afterAll(async () => {
		if (connection) {
			await connection.dropDatabase()
			await connection.close()
		}
	})

	it('returns grouped specifications for deleted unstocked and in-stock EPCs only', async () => {
		const result = await handler.execute()

		expect(result).toHaveLength(1)
		expect(result[0].factory_shoes_style).toBe('STYLE')
		expect(result[0].colorways).toHaveLength(1)
		expect(result[0].colorways[0]).toMatchObject({ color_sn: 'RED' })
		expect(result[0].colorways[0].batches).toHaveLength(1)
		expect(result[0].colorways[0].batches[0].mo_no).toBe('MO-1')
		expect(result[0].colorways[0].batches[0].sizes.sort()).toEqual(['01', '02', '03', '04'])
	})
})
