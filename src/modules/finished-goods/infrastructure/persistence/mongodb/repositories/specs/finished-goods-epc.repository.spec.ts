import { TransactionHost } from '@nestjs-cls/transactional'
import { createConnection } from 'mongoose'

import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { SizeNumber } from '@modules/finished-goods/domain/value-objects/size-number.vo'
import { FinishedGoodsEpcMatchSchema } from '../../schemas/epc-match.schema'
import { FinishedGoodsEpcRepository } from '../finished-goods-epc.repository'

describe('FinishedGoodsEpcRepository exchange counts', () => {
	afterEach(() => jest.restoreAllMocks())

	it('inserts missing CDC matches without changing existing matches, EPCs or ledgers', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const bulkWrite = jest.fn().mockResolvedValue(undefined)
		const epcModel = { bulkWrite: jest.fn() }
		const reconcile = jest.fn()
		const repository = new FinishedGoodsEpcRepository(
			{ tx: {} } as never,
			epcModel as never,
			{ bulkWrite } as never,
			{} as never,
			{ reconcile } as never
		)
		const item = {
			epc: 'EPC-1',
			mo_no: 'MO-1',
			old_mo_no: 'MO-0',
			factory_shoes_style: 'style',
			cust_shoes_style: 'style',
			color_sn: 'color',
			factory_code_produce: 'factory',
			size_numcode: '09'
		}

		await repository.insertEpcsMatchIfMissing([item])

		expect(bulkWrite).toHaveBeenCalledWith(
			[
				{
					updateOne: {
						filter: { epc: 'EPC-1' },
						update: {
							$setOnInsert: {
								epc: item.epc,
								mo_no: item.mo_no,
								factory_shoes_style: item.factory_shoes_style,
								cust_shoes_style: item.cust_shoes_style,
								color_sn: item.color_sn,
								factory_code_produce: item.factory_code_produce,
								size_numcode: item.size_numcode,
								created_at: expect.any(Date),
								updated_at: expect.any(Date)
							}
						},
						upsert: true,
						timestamps: false
					}
				}
			],
			expect.objectContaining({ session: {}, ordered: false, timestamps: false })
		)
		expect(epcModel.bulkWrite).not.toHaveBeenCalled()
		expect(reconcile).not.toHaveBeenCalled()
	})

	it('does not let Mongoose timestamps modify an existing match during CDC insert', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const connection = createConnection()
		const matchModel = connection.model('CdcInsertOnlyTest', FinishedGoodsEpcMatchSchema)
		const bulkWrite = jest.spyOn(matchModel.collection, 'bulkWrite').mockResolvedValue({} as never)
		const repository = new FinishedGoodsEpcRepository(
			{ tx: {} } as never,
			{} as never,
			matchModel,
			{} as never,
			{} as never
		)

		await repository.insertEpcsMatchIfMissing([
			{
				epc: 'EPC-1',
				mo_no: 'MO-1',
				factory_shoes_style: 'style',
				cust_shoes_style: 'style',
				color_sn: 'color',
				factory_code_produce: 'factory',
				size_numcode: '09'
			}
		])

		const operations = bulkWrite.mock.calls[0][0]
		expect(operations[0]).toHaveProperty('updateOne.update.$setOnInsert')
		expect(operations[0]).not.toHaveProperty('updateOne.update.$set')
		await connection.close()
	})

	it('writes a valid MongoDB update pipeline when upserting EPC matches', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const connection = createConnection()
		const matchModel = connection.model('EpcMatchPipelineTest', FinishedGoodsEpcMatchSchema)
		const matchBulkWrite = jest.spyOn(matchModel.collection, 'bulkWrite').mockResolvedValue({} as never)
		const epcModel = {
			find: jest
				.fn()
				.mockReturnValue({ read: () => ({ session: () => ({ lean: jest.fn().mockResolvedValue([]) }) }) }),
			bulkWrite: jest.fn().mockResolvedValue(undefined)
		}
		const repository = new FinishedGoodsEpcRepository(
			{ tx: {} } as never,
			epcModel as never,
			matchModel as never,
			{} as never,
			{ reconcile: jest.fn().mockResolvedValue(undefined) } as never
		)

		await repository.upsertEpcsMatch([
			{
				epc: 'EPC-1',
				mo_no: 'MO-1',
				old_mo_no: 'MO-0',
				factory_shoes_style: 'style',
				cust_shoes_style: 'style',
				color_sn: 'color',
				factory_code_produce: 'factory',
				size_numcode: '8'
			}
		])

		await connection.close()
		expect(epcModel.bulkWrite).toHaveBeenCalledTimes(1)
		expect(matchBulkWrite).toHaveBeenCalledTimes(1)
	})

	it('groups only scanning EPCs previously shipped into shipped size counts', async () => {
		const lean = jest.fn().mockResolvedValue([
			{
				epc: 'SHIPPED',
				mo_no: 'SOURCE',
				factory_shoes_style: 'style',
				color_sn: 'color',
				size_numcode: '8',
				status: FinishedGoodsEpcStatus.SCANNING,
				previous_status: FinishedGoodsEpcStatus.SHIPPED
			},
			{
				epc: 'NOT-SCANNING',
				mo_no: 'SOURCE',
				factory_shoes_style: 'style',
				color_sn: 'color',
				size_numcode: '8',
				status: FinishedGoodsEpcStatus.IN_STOCK,
				previous_status: FinishedGoodsEpcStatus.SHIPPED
			},
			{
				epc: 'NOT-SHIPPED',
				mo_no: 'SOURCE',
				factory_shoes_style: 'style',
				color_sn: 'color',
				size_numcode: '8',
				status: FinishedGoodsEpcStatus.SCANNING,
				previous_status: FinishedGoodsEpcStatus.IN_STOCK
			}
		])
		const epcModel = { find: jest.fn().mockReturnValue({ lean }) }
		const repository = new FinishedGoodsEpcRepository(
			{} as never,
			epcModel as never,
			{} as never,
			{} as never,
			{} as never
		)

		const [result] = await repository.getPendingExchangeMos('device', ['SOURCE'])

		expect(result).toHaveProperty('shipped_out_sizes', [{ size_numcode: new SizeNumber('8'), qty: 1 }])
	})
})
