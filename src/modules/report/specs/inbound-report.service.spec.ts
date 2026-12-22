import { ConfigService } from '@nestjs/config'
import mongoose from 'mongoose'
import { randomUUID } from 'node:crypto'

import { DailyMoInventoryLedgerSchema } from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/daily-mo-inventory-ledger.schema'
import { ManufacturingOrderDocument, ManufacturingOrderSchema } from '@modules/order/schemas/manufacturing-order.schema'
import { InboundReportService } from '../services/inbound-report.service'

function createService() {
	const exec = jest.fn().mockResolvedValue([])
	const query = {
		populate: jest.fn().mockReturnThis(),
		lean: jest.fn().mockReturnThis(),
		exec
	}
	const find = jest.fn().mockReturnValue(query)
	const service = new InboundReportService(
		{} as never,
		{ find } as never,
		{} as never,
		{} as never,
		new ConfigService<ProcessEnv>()
	)
	return { service, find }
}

describe('InboundReportService.getDailyInventoryLedger', () => {
	it('queries only ledgers with at least one explicitly non-voided transaction', async () => {
		const { service, find } = createService()
		await service.getDailyInventoryLedger('2026-11-17')

		expect(find).toHaveBeenCalledWith({
			date: '2026-11-17',
			$expr: {
				$anyElementTrue: [
					{
						$map: {
							input: { $objectToArray: { $ifNull: ['$transaction_history', {}] } },
							as: 'transaction',
							in: { $eq: ['$$transaction.v.voided', false] }
						}
					}
				]
			}
		})
	})
})

describe('InboundReportService.getInboundHistory', () => {
	const lineId = new mongoose.Types.ObjectId('64a000000000000000000001')
	const locationId = new mongoose.Types.ObjectId('64a000000000000000000002')

	function createHistoryService(sizeLedger: object | null, dailyLedgers: object[]) {
		const connection = mongoose.createConnection()
		connection.model('ManufacturingOrder', ManufacturingOrderSchema)
		const Order = connection.model<ManufacturingOrderDocument>('ManufacturingOrder')
		const DailyLedger = connection.model('DailyMoInventoryLedger', DailyMoInventoryLedgerSchema)
		const Department = connection.model('Department', new mongoose.Schema({ name: String }))
		const StorageLocation = connection.model('StorageLocation', new mongoose.Schema({ name: String }))
		jest.spyOn(Order.collection, 'findOne').mockResolvedValue({
			_id: new mongoose.Types.ObjectId(),
			mo_no: '16C02B004',
			order_qty: 20,
			size_ledger: sizeLedger
		})
		jest.spyOn(DailyLedger.collection, 'find').mockReturnValue({
			toArray: async () => dailyLedgers
		} as never)
		jest.spyOn(Department.collection, 'find').mockReturnValue({
			toArray: async () => [{ _id: lineId, name: 'Line A' }]
		} as never)
		jest.spyOn(StorageLocation.collection, 'find').mockReturnValue({
			toArray: async () => [{ _id: locationId, name: 'Location A' }]
		} as never)
		return new InboundReportService({} as never, {} as never, Order, {} as never, new ConfigService<ProcessEnv>())
	}

	const sizeLedger = {
		'07': { order_qty: 20, stocked_in_qty: 10, total_recall_tx: 2, total_return_tx: 1, shipped_out_qty: 3 }
	}

	it('preserves balance virtuals on hydrated manufacturing orders', () => {
		const connection = mongoose.createConnection()
		const Order = connection.model('ManufacturingOrder', ManufacturingOrderSchema)
		const doc = Order.hydrate({ mo_no: '16C02B004', order_qty: 20, size_ledger: sizeLedger })

		expect(doc.size_ledger.get('07')).toMatchObject({ instock_qty: 6, missing_qty: 14 })
	})

	it('preserves decimal size keys in the order, daily ledger and transactions', async () => {
		const service = createHistoryService(
			{ '06.5': { order_qty: 20, stocked_in_qty: 10, total_recall_tx: 2, total_return_tx: 1, shipped_out_qty: 3 } },
			[
				{
					date: '2026-12-22',
					mo_no: '16C02B004',
					size_ledger: { '06.5': { stocked_in_qty: 10, total_return_tx: null }, '07': null },
					transaction_history: {
						active: {
							time: '10:00',
							assembly_line: lineId,
							storage_location: locationId,
							size_ledger: { '06.5': { stocked_in_qty: 10 } }
						}
					}
				}
			]
		)

		const result = await service.getInboundHistory('16C02B004')

		expect(result).toMatchObject({
			accumulated_inbound_qty: 6,
			missing_qty: 14,
			progress: '30.00%',
			size_ledger: { '06.5': { instock_qty: 6, missing_qty: 14 } },
			daily_inbound_history: [
				{
					size_ledger: { '06.5': { stocked_in_qty: 10, total_recall_tx: 0, total_return_tx: null }, '07': null },
					transaction_history: [
						{
							assembly_line: { name: 'Line A' },
							storage_location: { name: 'Location A' },
							voided: false,
							size_ledger: { '06.5': { stocked_in_qty: 10, total_recall_tx: 0, total_return_tx: 0 } }
						}
					]
				}
			]
		})
	})

	it('calculates balances and retains active transactions from Mongoose maps', async () => {
		const service = createHistoryService(sizeLedger, [
			{
				date: '2026-12-22',
				mo_no: '16C02B004',
				size_ledger: { '07': { stocked_in_qty: 10, total_recall_tx: 2, total_return_tx: 1 } },
				transaction_history: {
					active: {
						time: '10:00',
						assembly_line: lineId,
						size_ledger: { '07': { stocked_in_qty: 10, total_recall_tx: 0, total_return_tx: 0 } },
						voided: false
					},
					voided: {
						time: '11:00',
						assembly_line: lineId,
						size_ledger: { '07': { stocked_in_qty: 0, total_recall_tx: 2, total_return_tx: 0 } },
						voided: true
					}
				}
			}
		])

		const result = await service.getInboundHistory('16C02B004')

		expect(result).toMatchObject({
			accumulated_inbound_qty: 6,
			missing_qty: 14,
			progress: '30.00%',
			size_ledger: { '07': { instock_qty: 6 } },
			daily_inbound_history: [
				{
					date: '2026-12-22',
					size_ledger: { '07': { stocked_in_qty: 10 } },
					transaction_history: [
						{ time: '10:00', voided: false },
						{ time: '11:00', voided: true }
					]
				}
			]
		})
	})

	it('excludes daily ledgers with absent, null or entirely voided transaction histories', async () => {
		const service = createHistoryService(sizeLedger, [
			{ date: '2026-12-20', mo_no: '16C02B004', size_ledger: {} },
			{ date: '2026-12-21', mo_no: '16C02B004', size_ledger: {}, transaction_history: null },
			{
				date: '2026-12-22',
				mo_no: '16C02B004',
				size_ledger: {},
				transaction_history: { voided: { time: '10:00', assembly_line: lineId, size_ledger: {}, voided: true } }
			}
		])

		const result = await service.getInboundHistory('16C02B004')

		expect(result.daily_inbound_history).toEqual([])
		expect(result.accumulated_inbound_qty).toBe(6)
	})

	it('reports a missing order size ledger instead of inventing a balance', async () => {
		const service = createHistoryService(null, [])

		await expect(service.getInboundHistory('16C02B004')).rejects.toThrow('size_ledger')
	})
})

const mongoUri = process.env.REPORT_TEST_MONGO_URI
const integration = mongoUri ? describe : describe.skip

integration('daily inbound ledger MongoDB filter', () => {
	it('includes mixed and active histories but excludes voided, empty, missing and other dates', async () => {
		if (!mongoUri) throw new Error('REPORT_TEST_MONGO_URI is required')
		const client = new mongoose.mongo.MongoClient(mongoUri)
		const database = client.db(`inbound_report_test_${randomUUID().replaceAll('-', '')}`)
		try {
			await client.connect()
			const collection = database.collection('ledgers')
			await collection.insertMany([
				{ name: 'active', date: '2026-11-17', transaction_history: { a: { voided: false } } },
				{ name: 'mixed', date: '2026-11-17', transaction_history: { a: { voided: true }, b: { voided: false } } },
				{ name: 'voided', date: '2026-11-17', transaction_history: { a: { voided: true } } },
				{ name: 'empty', date: '2026-11-17', transaction_history: {} },
				{ name: 'missing', date: '2026-11-17' },
				{ name: 'null', date: '2026-11-17', transaction_history: null },
				{ name: 'unspecified', date: '2026-11-17', transaction_history: { a: {} } },
				{ name: 'other-date', date: '2026-11-16', transaction_history: { a: { voided: false } } }
			])
			const { service, find } = createService()
			await service.getDailyInventoryLedger('2026-11-17')
			const filter = find.mock.calls[0][0]
			const matches = await collection.find(filter).sort({ name: 1 }).toArray()
			expect(matches.map((document) => document.name)).toEqual(['active', 'mixed'])
		} finally {
			await database.dropDatabase()
			await client.close()
		}
	})
})
