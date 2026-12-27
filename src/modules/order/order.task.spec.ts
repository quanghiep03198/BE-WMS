import mongoose from 'mongoose'

import { OrderTask } from './order.task'
import { ManufacturingOrderSchema } from './schemas/manufacturing-order.schema'
import { PurchaseOrderSchema } from './schemas/purchase-order.schema'

const bulkResult = {
	acknowledged: true,
	insertedCount: 0,
	matchedCount: 1,
	modifiedCount: 1,
	deletedCount: 0,
	upsertedCount: 0,
	insertedIds: {},
	upsertedIds: {}
}
const config = { get: (key: string) => (key === 'NODE_ENV' ? 'production' : 'VA1') }

describe('ERP order sync', () => {
	it('syncs ordinary manufacturing-order sizes through Mongoose bulkWrite', async () => {
		const connection = mongoose.createConnection()
		const Order = connection.model('OrderTaskSyncTest', ManufacturingOrderSchema)
		const bulkWrite = jest.spyOn(Order.collection, 'bulkWrite').mockResolvedValue(bulkResult)
		const dataSource = {
			query: jest
				.fn()
				.mockResolvedValue([
					{ mo_no: 'TEST-MO', order_qty: 10, size_ledger: JSON.stringify({ '07': { order_qty: 10 } }) }
				])
		}
		const task = new OrderTask(config as never, dataSource as never, Order as never, {} as never, {})

		await task.handleSyncManufacturingOrder()

		expect(bulkWrite).toHaveBeenCalledTimes(1)
		expect(dataSource.query).toHaveBeenCalledWith(expect.any(String), ['VA1'])
		expect(bulkWrite.mock.calls[0][0][0]).toMatchObject({
			updateOne: { filter: { mo_no: 'TEST-MO' }, upsert: true }
		})
		await connection.close()
	})

	it('syncs ordinary purchase-order sizes through Mongoose bulkWrite', async () => {
		const connection = mongoose.createConnection()
		const Order = connection.model('PurchaseOrderTaskSyncTest', PurchaseOrderSchema)
		const bulkWrite = jest.spyOn(Order.collection, 'bulkWrite').mockResolvedValue(bulkResult)
		const dataSource = {
			query: jest.fn().mockResolvedValue([
				{
					po: 'TEST-PO',
					order_qty: 10,
					brand_name: 'brand',
					factory_shoes_style: 'style',
					cust_shoes_style: 'style',
					color_sn: 'color',
					packing: JSON.stringify({ 'TEST-MO': { '07': 10 } }),
					shipping_progress: JSON.stringify({ '07': { order_qty: 10 } })
				}
			])
		}
		const task = new OrderTask(config as never, dataSource as never, {} as never, Order as never, {})

		await task.handleSyncPurchaseOrder()

		expect(bulkWrite).toHaveBeenCalledTimes(1)
		expect(dataSource.query).toHaveBeenCalledWith(expect.any(String))
		expect(bulkWrite.mock.calls[0][0][0]).toMatchObject({
			updateOne: { filter: { po: 'TEST-PO' }, upsert: true }
		})
		await connection.close()
	})
})
