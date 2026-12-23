import { TransactionHost } from '@nestjs-cls/transactional'
import { format, subMonths } from 'date-fns'
import { model } from 'mongoose'

import { DeleteScanningEpcsHandler } from '@modules/finished-goods/application/commands/delete-scanning-epcs/delete-scanning-epcs.handler'
import { DeleteScanningMoHandler } from '@modules/finished-goods/application/commands/delete-scanning-mo/delete-scanning-mo.handler'
import { RestoreDeletedEpcsHandler } from '@modules/finished-goods/application/commands/restore-deleted-epcs/restore-deleted-epcs.handler'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { InventoryAuditCheckoutPipelineBuilder } from '@modules/inventory/infrastructure/persistence/mongodb/builders/inventory-audit-checkout-pipeline.builder'
import { InventoryAuditRepository } from '@modules/inventory/infrastructure/persistence/mongodb/repositories/inventory-audit.repository'
import { MoInventoryAuditSchema } from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema'
import { OrderTask } from '@modules/order/order.task'
import { FinishedGoodsEpcRepository } from '../finished-goods-epc.repository'
import { InventoryLedgerRepository } from '../inventory-ledger.repository'
import { ManufacturingOrderExchangeLedgerRepository } from '../manufacturing-order-exchange-ledger.repository'
import { StockTransactionMongoRepository } from '../stock-transaction-mongo.repository'

describe('MO revision during inventory writes', () => {
	afterEach(() => {
		jest.restoreAllMocks()
		jest.useRealTimers()
	})

	it.each(['05', '05.5'])('writes the audit fluctuation for size %s through Mongoose bulk casting', async (size) => {
		const Audit = model(`AuditBulkSize${size.replace('.', '_')}`, MoInventoryAuditSchema)
		const bulkWrite = jest.spyOn(Audit.collection, 'bulkWrite').mockResolvedValue({} as never)
		const order = {
			mo_no: 'MO-1',
			size_ledger: { [size]: { order_qty: 10 } }
		}
		const query = { session: jest.fn().mockReturnThis(), read: jest.fn().mockReturnThis(), lean: async () => [order] }
		const repository = new InventoryAuditRepository(
			{ tx: {} } as never,
			Audit as never,
			{ find: () => query } as never,
			{ aggregate: async () => [] } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ bulkWrite: jest.fn() } as never
		)
		await repository.updateInventoryAuditFluctuation({
			mo_no: 'MO-1',
			size_ledger: { [size]: { stocked_in_qty: 1, total_recall_tx: 0, total_return_tx: 0, shipped_out_qty: 0 } }
		})

		expect(bulkWrite).toHaveBeenCalledTimes(1)
		expect(bulkWrite.mock.calls[0][0][0]).toMatchObject({
			updateOne: { filter: { mo_no: 'MO-1' }, upsert: true }
		})
	})

	it.each(['05', '05.5'])('writes exchange audit defaults for size %s through Mongoose casting', async (size) => {
		const Audit = model(`ExchangeAuditSize${size.replace('.', '_')}`, MoInventoryAuditSchema)
		const write = jest.spyOn(Audit.collection, 'updateOne').mockResolvedValue({ matchedCount: 1 } as never)
		const query = { read: jest.fn().mockReturnThis(), session: jest.fn().mockReturnThis(), lean: async () => null }
		jest.spyOn(Audit, 'findOne').mockReturnValue(query as never)
		const orders = {
			find: () => ({
				read: () => ({
					session: () => ({
						lean: async () => [{ mo_no: 'MO-1', size_ledger: { [size]: { order_qty: 10 } } }]
					})
				})
			}),
			updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 })
		}
		const repository = new ManufacturingOrderExchangeLedgerRepository(
			orders as never,
			Audit as never,
			{ bulkWrite: jest.fn() } as never
		)
		await repository.reconcile(
			new Map([['MO-1', new Map([[size, { stockedInQty: 1, shippedOutQty: 0 }]])]]),
			{} as never
		)
		expect(write).toHaveBeenCalledTimes(1)
	})

	it.each(['EPC', 'MO'] as const)('increments EPC revision when deleting a scanning %s', async (kind) => {
		const updateMany = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(undefined) })
		if (kind === 'EPC')
			await new DeleteScanningEpcsHandler({ updateMany } as never).execute({
				pendingDeleteEpcs: ['EPC-1'],
				rescannable: true
			})
		else
			await new DeleteScanningMoHandler({ updateMany } as never).execute({
				stockFlow: 'inbound',
				manufacturingOrder: 'MO-1',
				rescannable: true
			})

		expect(updateMany.mock.calls[0][1]).toEqual(
			expect.arrayContaining([
				{ $set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } }) }
			])
		)
	})

	it('preserves decimal size keys during outbound rollback', async () => {
		const bulkWrite = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const dailyUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const poUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const audit = { updateInventoryAuditFluctuation: jest.fn().mockResolvedValue(undefined) }
		const repository = new InventoryLedgerRepository(
			{} as never,
			{ bulkWrite } as never,
			{} as never,
			{ updateOne: dailyUpdate } as never,
			{ updateOne: poUpdate } as never,
			audit as never,
			{ tx: {} } as never
		)

		await repository.rollbackOutboundFluctuation({
			id: 'tx',
			po: 'PO-1',
			tx_at: '2026-01-02 12:00:00',
			changes: [{ mo_no: 'MO-1', size_ledger: { '05.5': { shipped_out_qty: 1 } } }]
		} as never)

		expect(JSON.stringify(dailyUpdate.mock.calls[0][0])).toContain('"05.5"')
		expect(dailyUpdate.mock.calls[0][1]).toEqual([
			{ $set: expect.objectContaining({ shipping_progress: expect.objectContaining({ $let: expect.anything() }) }) }
		])
		expect(poUpdate.mock.calls[0][1]).toEqual([
			{ $set: expect.objectContaining({ shipping_progress: expect.objectContaining({ $let: expect.anything() }) }) }
		])
		expect(bulkWrite.mock.calls[0][0][0].updateOne.update).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
		expect(audit.updateInventoryAuditFluctuation).toHaveBeenCalledWith(
			expect.objectContaining({ size_ledger: { '05.5': expect.objectContaining({ shipped_out_qty: -1 }) } })
		)
	})

	it.each([
		['instock', 'instock'],
		[undefined, null]
	])('filters inbound MO deletion by literal previous_status %s', async (previousStatus, expected) => {
		const updateMany = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(undefined) })

		await new DeleteScanningMoHandler({ updateMany } as never).execute({
			stockFlow: 'inbound',
			manufacturingOrder: 'MO-1',
			rescannable: false,
			previousStatus,
			deviceSerialNumber: 'SN-1'
		})

		expect(updateMany.mock.calls[0][0].previous_status).toEqual({ $eq: expected })
	})

	it('increments EPC and match revisions during the existing MO exchange write', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const matchUpdate = jest.fn().mockResolvedValue(undefined)
		const epcUpdate = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsEpcRepository(
			{ tx: {} } as never,
			{
				find: jest
					.fn()
					.mockReturnValue({ read: () => ({ session: () => ({ lean: jest.fn().mockResolvedValue([]) }) }) }),
				updateMany: epcUpdate
			} as never,
			{ updateMany: matchUpdate } as never,
			{} as never,
			{ reconcile: jest.fn().mockResolvedValue(undefined) } as never
		)

		await repository.exchangeManufacturingOrder(['EPC-1'], 'MO-1')

		expect(matchUpdate.mock.calls[0][1]).toEqual(
			expect.arrayContaining([
				{ $set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } }) }
			])
		)
		expect(epcUpdate.mock.calls[0][1]).toEqual(expect.objectContaining({ $inc: { revision: 1 } }))
	})

	it('increments EPC and match revisions when upserting match data', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const matchBulkWrite = jest.fn().mockResolvedValue(undefined)
		const epcBulkWrite = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsEpcRepository(
			{ tx: {} } as never,
			{
				find: jest
					.fn()
					.mockReturnValue({ read: () => ({ session: () => ({ lean: jest.fn().mockResolvedValue([]) }) }) }),
				bulkWrite: epcBulkWrite
			} as never,
			{ bulkWrite: matchBulkWrite } as never,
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

		expect(matchBulkWrite.mock.calls[0][0][0].updateOne.update).toEqual(
			expect.arrayContaining([
				{ $set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } }) }
			])
		)
		expect(epcBulkWrite.mock.calls[0][0][0].updateOne.update).toEqual(
			expect.objectContaining({ $inc: { revision: 1 } })
		)
	})

	it('increments EPC revision when restoring a deleted EPC', async () => {
		const updateManyDeleted = jest.fn().mockResolvedValue(undefined)
		const handler = new RestoreDeletedEpcsHandler({ updateManyDeleted } as never)

		await handler.execute({ epcs: ['EPC-1'] })

		expect(updateManyDeleted).toHaveBeenCalledWith(
			{ epc: { $in: ['EPC-1'] } },
			expect.objectContaining({ $inc: { revision: 1 } }),
			expect.anything()
		)
	})

	it('increments EPC revision when scanning an EPC', async () => {
		const bulkWrite = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsEpcRepository(
			{} as never,
			{ bulkWrite } as never,
			{} as never,
			{} as never,
			{} as never
		)

		await repository.bulkWriteInventoryEpcs({
			action: 'inbound',
			payload: {
				deviceSerialNumber: 'device',
				epcs: [
					{
						epc: 'EPC-1',
						mo_no: 'MO-1',
						factory_shoes_style: 'style',
						color_sn: 'color',
						size_numcode: '8',
						factory_code_produce: 'factory'
					}
				]
			}
		})

		expect(bulkWrite.mock.calls[0][0][0].updateOne.update).toEqual(
			expect.arrayContaining([
				{ $set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } }) }
			])
		)
	})

	it('increments EPC revision when restoring an ineligible scan', async () => {
		const updateMany = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsEpcRepository(
			{} as never,
			{ updateMany } as never,
			{} as never,
			{} as never,
			{} as never
		)

		await repository.resolveIneligibleRestockEpcs('device', 'MO-1')

		expect(updateMany.mock.calls[0][1]).toEqual(
			expect.arrayContaining([
				{ $set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } }) }
			])
		)
	})

	it.each(['inbound', 'outbound'] as const)('increments EPC revision during %s rollback', async (direction) => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const inbound = direction === 'inbound'
		const epc = {
			epc: 'EPC-1',
			last_tx: 'tx',
			mo_no: 'MO-1',
			size_numcode: '8',
			status: inbound ? FinishedGoodsEpcStatus.IN_STOCK : FinishedGoodsEpcStatus.SHIPPED,
			scannable: inbound,
			deleted: false,
			inbound_times: 1
		}
		const updateMany = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const repository = new StockTransactionMongoRepository(
			{ find: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue([epc]) }), updateMany } as never,
			{
				getInboundTransactionHistory: jest.fn().mockResolvedValue({
					mo_no: 'MO-1',
					tx_type: 'stock_in',
					changes: { '8': { stocked_in_qty: 1, total_return_tx: 0 } }
				}),
				getOutboundTransactionHistory: jest.fn().mockResolvedValue({
					changes: [{ mo_no: 'MO-1', size_ledger: { '8': { shipped_out_qty: 1 } } }]
				}),
				rollbackInboundFluctuation: jest.fn().mockResolvedValue(undefined),
				rollbackOutboundFluctuation: jest.fn().mockResolvedValue(undefined)
			} as never,
			{} as never,
			{ tx: {} } as never,
			{ enqueueVoid: jest.fn().mockResolvedValue(undefined) },
			{}
		)

		if (inbound) await repository.rollbackInboundTransaction('tx')
		else await repository.rollbackOutboundTransaction('tx')

		expect(updateMany.mock.calls[0][1]).toEqual(
			expect.arrayContaining([
				{ $set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } }) }
			])
		)
	})

	it('increments EPC revision atomically during stock-in', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const bulkWrite = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const repository = new StockTransactionMongoRepository(
			{ bulkWrite } as never,
			{ commitInventoryLedgerOnStockIn: jest.fn().mockResolvedValue({ mo_no: 'MO-1', size_ledger: {} }) } as never,
			{} as never,
			{ tx: {} } as never,
			{ enqueue: jest.fn().mockResolvedValue(undefined) },
			{}
		)

		await repository.stockIn('tx', [
			{
				getStockKeepingUnit: () => 'EPC-1',
				getAssemblyLine: () => 'line',
				getStorageLocation: () => 'location'
			} as never
		])

		const operations = bulkWrite.mock.calls[0][0]
		expect(operations[0].updateOne.update).toEqual(
			expect.arrayContaining([
				{ $set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } }) }
			])
		)
	})

	it('increments EPC revision atomically during stock-out', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const bulkWrite = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const repository = new StockTransactionMongoRepository(
			{ bulkWrite } as never,
			{ commitInventoryLedgerOnStockOut: jest.fn().mockResolvedValue([]) } as never,
			{ applyShippingProgressForStockOut: jest.fn().mockResolvedValue(undefined) } as never,
			{ tx: {} } as never,
			{ enqueue: jest.fn().mockResolvedValue(undefined) },
			{}
		)

		await repository.stockOut('tx', [{ getStockKeepingUnit: () => 'EPC-1', getPurchaseOrder: () => 'PO-1' } as never])

		expect(bulkWrite.mock.calls[0][0][0].updateOne.update).toEqual(expect.objectContaining({ $inc: { revision: 1 } }))
	})

	it('increments EPC revision atomically during recall', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const updateMany = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const repository = new StockTransactionMongoRepository(
			{ updateMany } as never,
			{ commitInventoryLedgerOnRecall: jest.fn().mockResolvedValue({ mo_no: 'MO-1', size_ledger: {} }) } as never,
			{} as never,
			{ tx: {} } as never,
			{ enqueue: jest.fn().mockResolvedValue(undefined) },
			{}
		)

		await repository.recallFromStock('tx', [{ getStockKeepingUnit: () => 'EPC-1' } as never])

		expect(updateMany.mock.calls[0][1]).toEqual(
			expect.arrayContaining([
				{ $set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } }) }
			])
		)
	})

	it('initializes checkout audit revisions and increments the target revision on merge', () => {
		const pipeline = InventoryAuditCheckoutPipelineBuilder.build({ checkoutMonth: '2026-01', nextMonth: '2026-02' })

		expect(pipeline.at(-2)).toEqual({ $set: { revision: 1 } })
		expect(pipeline.at(-1)).toEqual({
			$merge: {
				into: 'mo_inventory_audit',
				on: ['mo_no', 'year_month'],
				whenMatched: [
					{
						$replaceWith: {
							$mergeObjects: ['$$ROOT', '$$new', { revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } }]
						}
					}
				],
				whenNotMatched: 'insert'
			}
		})
	})

	it('increments audit revision when supplemental quantities change', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const updateOne = jest.fn().mockReturnValue({
			session: () => ({ exec: jest.fn().mockResolvedValue({ matchedCount: 1, upsertedCount: 0 }) })
		})
		const db = { collection: () => ({ bulkWrite: jest.fn(), findOne: jest.fn().mockResolvedValue(null) }) }
		const control = { findOne: () => ({ session: () => ({ lean: () => ({ exec: async () => null }) }) }) }
		const repository = new InventoryAuditRepository(
			{ tx: {} } as never,
			{ updateOne, db } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			control as never,
			{} as never,
			{} as never,
			{ bulkWrite: jest.fn() } as never
		)

		await repository.saveSupplementalQty(
			{ mo_no: 'MO-1', year_month: format(new Date(), 'yyyy-MM') },
			{ 'size_ledger.8.supplemental_stocked_in_qty': 1 },
			'user' as never
		)

		expect(updateOne).toHaveBeenCalledWith(
			expect.objectContaining({ mo_no: 'MO-1', inventory_closure_status: 'pending' }),
			[{ $set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } }) }],
			{ upsert: false }
		)
	})

	it('preserves decimal size keys when editing supplemental inventory quantities', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const updateOne = jest.fn().mockReturnValue({
			session: () => ({ exec: jest.fn().mockResolvedValue({ matchedCount: 1, upsertedCount: 0 }) })
		})
		const control = { findOne: () => ({ session: () => ({ lean: () => ({ exec: async () => null }) }) }) }
		const repository = new InventoryAuditRepository(
			{ tx: {} } as never,
			{ updateOne, db: { collection: () => ({ bulkWrite: jest.fn() }) } } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			control as never,
			{} as never,
			{} as never,
			{ bulkWrite: jest.fn() } as never
		)

		await repository.saveSupplementalQty(
			{ mo_no: 'MO-1', year_month: format(new Date(), 'yyyy-MM') },
			{ 'size_ledger.05.5.supplemental_stocked_in_qty': 1 },
			'user' as never
		)

		const update = updateOne.mock.calls[0][1]
		expect(update).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
		expect(JSON.stringify(update)).toContain('"05.5"')
	})

	it('increments audit revision when closing the month', async () => {
		const closingDay = new Date()
		closingDay.setDate(3)
		jest.useFakeTimers().setSystemTime(closingDay)
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const updateMany = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const control = {
			bulkWrite: jest.fn(),
			updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
			findOne: jest.fn().mockResolvedValue(null)
		}
		const collection = {
			findOne: jest.fn().mockResolvedValue(null),
			find: () => ({ toArray: jest.fn().mockResolvedValue([{ inventory_closure_status: 'pending' }]) }),
			updateMany
		}
		const repository = new InventoryAuditRepository(
			{} as never,
			{
				db: { collection: () => control },
				collection,
				updateMany,
				aggregate: jest.fn().mockReturnValue({ session: () => ({ exec: jest.fn().mockResolvedValue([]) }) })
			} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			control as never,
			{} as never,
			{} as never,
			{} as never
		)

		const month = format(subMonths(new Date(), 1), 'yyyy-MM')
		await repository.persistCheckout(month, format(new Date(), 'yyyy-MM'), [], false)

		expect(updateMany).toHaveBeenCalledWith(
			expect.objectContaining({ year_month: month, inventory_closure_status: 'pending' }),
			expect.objectContaining({ $inc: { revision: 1 } }),
			expect.anything()
		)
	})

	it('increments audit revision when inventory fluctuation is recorded', async () => {
		const session = {}
		const bulkWrite = jest.fn().mockResolvedValue(undefined)
		const repository = new InventoryAuditRepository(
			{ tx: session } as never,
			{ bulkWrite, db: { collection: () => ({ bulkWrite: jest.fn() }) } } as never,
			{
				find: jest.fn().mockReturnValue({
					session: () => ({
						read: () => ({
							lean: jest.fn().mockResolvedValue([{ mo_no: 'MO-1', size_ledger: { '8': { order_qty: 5 } } }])
						})
					})
				})
			} as never,
			{ aggregate: jest.fn().mockResolvedValue([]) } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ bulkWrite: jest.fn() } as never
		)

		await repository.updateInventoryAuditFluctuation({
			mo_no: 'MO-1',
			size_ledger: { '8': { stocked_in_qty: 1 } }
		} as never)

		expect(bulkWrite).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					updateOne: expect.objectContaining({
						update: [
							expect.objectContaining({
								$set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } })
							})
						]
					})
				})
			],
			expect.objectContaining({ session })
		)
	})

	it('preserves decimal size keys when recording audit fluctuations', async () => {
		const bulkWrite = jest.fn().mockResolvedValue(undefined)
		const repository = new InventoryAuditRepository(
			{ tx: {} } as never,
			{ bulkWrite, db: { collection: () => ({ bulkWrite: jest.fn() }) } } as never,
			{
				find: jest.fn().mockReturnValue({
					session: () => ({
						read: () => ({
							lean: jest.fn().mockResolvedValue([{ mo_no: 'MO-1', size_ledger: { '05.5': { order_qty: 5 } } }])
						})
					})
				})
			} as never,
			{ aggregate: jest.fn().mockResolvedValue([]) } as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ bulkWrite: jest.fn() } as never
		)

		await repository.updateInventoryAuditFluctuation({
			mo_no: 'MO-1',
			size_ledger: { '05.5': { stocked_in_qty: 1 } }
		} as never)

		const update = bulkWrite.mock.calls[0][0][0].updateOne.update
		expect(update).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
		expect(JSON.stringify(update)).toContain('"05.5"')
	})

	it('increments MO and audit revisions when reconciling an exchange', async () => {
		const session = {}
		const orderUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const auditUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const result = (value: object | null) => ({
			read: () => ({ session: () => ({ lean: jest.fn().mockResolvedValue(value) }) })
		})
		const repository = new ManufacturingOrderExchangeLedgerRepository(
			{
				find: jest.fn().mockReturnValue(result([{ mo_no: 'MO-1', size_ledger: { '8': { order_qty: 5 } } }])),
				updateOne: orderUpdate
			} as never,
			{
				db: { collection: () => ({ bulkWrite: jest.fn() }) },
				findOne: jest.fn().mockReturnValue(result(null)),
				updateOne: auditUpdate
			} as never,
			{ bulkWrite: jest.fn() } as never
		)

		await repository.reconcile(
			new Map([['MO-1', new Map([['8', { stockedInQty: 1, shippedOutQty: 0 }]])]]),
			session as never
		)

		expect(orderUpdate).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ $inc: expect.objectContaining({ revision: 1 }) }),
			{ session }
		)
		expect(auditUpdate).toHaveBeenCalledWith(
			expect.anything(),
			[
				expect.objectContaining({
					$set: expect.objectContaining({ revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } })
				})
			],
			{ session, upsert: true }
		)
	})

	it('preserves decimal size keys while reconciling exchange ledgers', async () => {
		const orderUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const auditUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const result = (value: object | null) => ({
			read: () => ({ session: () => ({ lean: jest.fn().mockResolvedValue(value) }) })
		})
		const repository = new ManufacturingOrderExchangeLedgerRepository(
			{
				find: jest.fn().mockReturnValue(result([{ mo_no: 'MO-1', size_ledger: { '05.5': { order_qty: 5 } } }])),
				updateOne: orderUpdate
			} as never,
			{
				db: { collection: () => ({ bulkWrite: jest.fn() }) },
				findOne: jest.fn().mockReturnValue(result(null)),
				updateOne: auditUpdate
			} as never,
			{ bulkWrite: jest.fn() } as never
		)

		await repository.reconcile(
			new Map([['MO-1', new Map([['05.5', { stockedInQty: 1, shippedOutQty: 0 }]])]]),
			{} as never
		)

		expect(JSON.stringify(orderUpdate.mock.calls[0][0])).toContain('"05.5"')
		expect(orderUpdate.mock.calls[0][1]).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
		expect(auditUpdate.mock.calls[0][1]).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
	})

	it('increments revision when ERP sync changes an MO', async () => {
		const query = jest
			.fn()
			.mockResolvedValueOnce([{ created: new Date('2026-01-02'), updated: new Date('2026-01-02') }])
			.mockResolvedValueOnce([{ mo_no: 'MO-1', size_ledger: '{"8":{"order_qty":5}}' }])
		const bulkWrite = jest.fn().mockResolvedValue(undefined)
		const task = new OrderTask(
			{ query } as never,
			{ bulkWrite } as never,
			{} as never,
			{
				get: jest.fn().mockResolvedValue({ created: new Date('2026-01-01'), updated: new Date('2026-01-01') }),
				set: jest.fn().mockResolvedValue(undefined)
			} as never,
			{ info: jest.fn(), warn: jest.fn() }
		)

		await task.handleSyncManufacturingOrder()

		expect(bulkWrite).toHaveBeenCalledWith([
			expect.objectContaining({
				updateOne: expect.objectContaining({
					update: [
						{
							$set: expect.objectContaining({
								revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
							})
						}
					]
				})
			})
		])
	})

	it('preserves decimal size keys in ERP manufacturing-order updates', async () => {
		const query = jest
			.fn()
			.mockResolvedValueOnce([{ created: new Date('2026-01-02'), updated: new Date('2026-01-02') }])
			.mockResolvedValueOnce([{ mo_no: 'MO-1', size_ledger: '{"05.5":{"order_qty":5}}' }])
		const bulkWrite = jest.fn().mockResolvedValue(undefined)
		const task = new OrderTask(
			{ query } as never,
			{ bulkWrite } as never,
			{} as never,
			{
				get: jest.fn().mockResolvedValue({ created: new Date('2026-01-01'), updated: new Date('2026-01-01') }),
				set: jest.fn().mockResolvedValue(undefined)
			} as never,
			{ info: jest.fn(), warn: jest.fn() }
		)

		await task.handleSyncManufacturingOrder()

		const update = bulkWrite.mock.calls[0][0][0].updateOne.update
		expect(update).toEqual([
			{
				$set: expect.objectContaining({
					size_ledger: expect.objectContaining({ $let: expect.anything() }),
					revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
				})
			}
		])
		expect(JSON.stringify(update)).toContain('"05.5"')
	})

	it('preserves decimal size keys in ERP purchase-order synchronization', async () => {
		const query = jest
			.fn()
			.mockResolvedValueOnce([{ created: new Date('2026-01-02'), updated: new Date('2026-01-02') }])
			.mockResolvedValueOnce([
				{ po: 'PO-1', shipping_progress: '{"05.5":{"order_qty":5}}', packing: '{"MO-1":{"05.5":5}}' }
			])
		const bulkWrite = jest.fn().mockResolvedValue(undefined)
		const task = new OrderTask(
			{ query } as never,
			{} as never,
			{ bulkWrite } as never,
			{
				get: jest.fn().mockResolvedValue({ created: new Date('2026-01-01'), updated: new Date('2026-01-01') }),
				set: jest.fn().mockResolvedValue(undefined)
			} as never,
			{ info: jest.fn(), warn: jest.fn() }
		)

		await task.handleSyncPurchaseOrder()

		const update = bulkWrite.mock.calls[0][0][0].updateOne.update
		expect(update).toEqual([
			{
				$set: expect.objectContaining({
					shipping_progress: expect.objectContaining({ $let: expect.anything() }),
					packing: expect.objectContaining({ $let: expect.anything() })
				})
			}
		])
		expect(JSON.stringify(update)).toContain('"05.5"')
	})

	it('increments revision when an inbound transaction is rolled back', async () => {
		const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const repository = new InventoryLedgerRepository(
			{} as never,
			{ updateOne } as never,
			{ updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }) } as never,
			{} as never,
			{} as never,
			{ updateInventoryAuditFluctuation: jest.fn().mockResolvedValue(undefined) } as never,
			{ tx: {} } as never
		)

		await repository.rollbackInboundFluctuation({
			id: 'tx',
			mo_no: 'MO-1',
			tx_at: '2026-01-02 12:00:00',
			changes: { '8': { stocked_in_qty: 1 } }
		} as never)

		expect(updateOne).toHaveBeenCalledWith(
			expect.objectContaining({ mo_no: 'MO-1' }),
			{ $inc: { 'size_ledger.8.stocked_in_qty': -1, revision: 1 } },
			expect.anything()
		)
	})

	it('preserves decimal size keys during inbound rollback', async () => {
		const orderUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const dailyUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const audit = { updateInventoryAuditFluctuation: jest.fn().mockResolvedValue(undefined) }
		const repository = new InventoryLedgerRepository(
			{} as never,
			{ updateOne: orderUpdate } as never,
			{ updateOne: dailyUpdate } as never,
			{} as never,
			{} as never,
			audit as never,
			{ tx: {} } as never
		)

		await repository.rollbackInboundFluctuation({
			id: 'tx',
			mo_no: 'MO-1',
			tx_at: '2026-01-01 10:00:00',
			changes: { '05.5': { stocked_in_qty: 1, total_recall_tx: 0, total_return_tx: 0, shipped_out_qty: 0 } }
		} as never)

		expect(JSON.stringify(dailyUpdate.mock.calls[0][0])).toContain('"05.5"')
		expect(dailyUpdate.mock.calls[0][1]).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
		expect(orderUpdate.mock.calls[0][1]).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
		expect(audit.updateInventoryAuditFluctuation).toHaveBeenCalledWith(
			expect.objectContaining({ size_ledger: { '05.5': expect.objectContaining({ stocked_in_qty: -1 }) } })
		)
	})

	it('increments revision when an outbound transaction is rolled back', async () => {
		const bulkWrite = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const repository = new InventoryLedgerRepository(
			{} as never,
			{ bulkWrite } as never,
			{} as never,
			{ updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }) } as never,
			{ updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }) } as never,
			{ updateInventoryAuditFluctuation: jest.fn().mockResolvedValue(undefined) } as never,
			{ tx: {} } as never
		)

		await repository.rollbackOutboundFluctuation({
			id: 'tx',
			po: 'PO-1',
			tx_at: '2026-01-02 12:00:00',
			changes: [{ mo_no: 'MO-1', size_ledger: { '8': { shipped_out_qty: 1 } } }]
		} as never)

		expect(bulkWrite).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					updateOne: expect.objectContaining({
						update: { $inc: { 'size_ledger.8.shipped_out_qty': -1, revision: 1 } }
					})
				})
			],
			expect.anything()
		)
	})

	it.each([
		['stock-in', 'stocked_in_qty'],
		['recall', 'total_recall_tx']
	] as const)('increments revision atomically on %s', async (operation, field) => {
		const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const session = {}
		const repository = new InventoryLedgerRepository(
			{} as never,
			{ updateOne } as never,
			{ updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }) } as never,
			{} as never,
			{} as never,
			{ updateInventoryAuditFluctuation: jest.fn().mockResolvedValue(undefined) } as never,
			{ tx: session } as never
		)
		jest.spyOn(repository, 'getPendingInventoryFluctuation').mockResolvedValue({
			mo_no: 'MO-1',
			factory_code_produce: 'factory',
			factory_shoes_style: 'style',
			color_sn: 'color',
			size_ledger: { '8': { [field]: 1 } }
		} as never)
		const epcs = [{ getAssemblyLine: () => 'line', getStorageLocation: () => 'location' }] as never

		if (operation === 'stock-in') await repository.commitInventoryLedgerOnStockIn('tx', epcs)
		else await repository.commitInventoryLedgerOnRecall('tx', epcs)

		expect(updateOne).toHaveBeenCalledWith(
			expect.objectContaining({ mo_no: 'MO-1' }),
			{ $inc: { [`size_ledger.8.${field}`]: 1, revision: 1 } },
			{ session }
		)
	})

	it('uses literal decimal size keys for stock-in guards and ledger writes', async () => {
		const orderUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const dailyUpdate = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const repository = new InventoryLedgerRepository(
			{} as never,
			{ updateOne: orderUpdate } as never,
			{ updateOne: dailyUpdate } as never,
			{} as never,
			{} as never,
			{ updateInventoryAuditFluctuation: jest.fn().mockResolvedValue(undefined) } as never,
			{ tx: {} } as never
		)
		jest.spyOn(repository, 'getPendingInventoryFluctuation').mockResolvedValue({
			mo_no: 'MO-1',
			factory_code_produce: 'factory',
			factory_shoes_style: 'style',
			color_sn: 'color',
			size_ledger: { '05.5': { stocked_in_qty: 1, total_recall_tx: 0, total_return_tx: 0, shipped_out_qty: 0 } }
		})

		await repository.commitInventoryLedgerOnStockIn('tx', [
			{ getAssemblyLine: () => 'line', getStorageLocation: () => 'location' }
		] as never)

		expect(JSON.stringify(orderUpdate.mock.calls[0][0])).toContain('"$getField"')
		expect(JSON.stringify(orderUpdate.mock.calls[0][0])).toContain('"05.5"')
		expect(orderUpdate.mock.calls[0][1]).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
		expect(dailyUpdate.mock.calls[0][1]).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
	})

	it('increments revision atomically with the shipped quantity', async () => {
		const bulkWrite = jest.fn().mockResolvedValue({ matchedCount: 1 })
		const audit = { updateInventoryAuditFluctuation: jest.fn().mockResolvedValue(undefined) }
		const session = {}
		const repository = new InventoryLedgerRepository(
			{} as never,
			{ bulkWrite } as never,
			{} as never,
			{} as never,
			{} as never,
			audit as never,
			{ tx: session } as never
		)
		jest.spyOn(repository, 'getPendingInventoryFluctuation').mockResolvedValue([
			{
				mo_no: 'MO-1',
				factory_code_produce: 'factory',
				factory_shoes_style: 'style',
				color_sn: 'color',
				size_ledger: { '8': { shipped_out_qty: 1 } }
			}
		] as never)

		await repository.commitInventoryLedgerOnStockOut([])

		expect(bulkWrite).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					updateOne: expect.objectContaining({
						update: { $inc: { 'size_ledger.8.shipped_out_qty': 1, revision: 1 } }
					})
				})
			],
			expect.objectContaining({ session })
		)
	})
})
