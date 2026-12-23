import { TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { ConflictException } from '@nestjs/common'
import { format, subMonths } from 'date-fns'
import mongoose from 'mongoose'
import { randomUUID } from 'node:crypto'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import {
	DailyMoInventoryLedger,
	DailyMoInventoryLedgerSchema
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/daily-mo-inventory-ledger.schema'
import {
	DailyPoShippingProgress,
	DailyPoShippingProgressSchema
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/daily-po-shipping-progress.schema'
import { InventoryClosureService } from '@modules/inventory/application/services/inventory-closure.service'
import {
	ClosureLockExpiredException,
	DuplicatedCheckoutProcessException,
	EarlierInventoryMonthPendingException,
	InventoryNotEligibleForCheckoutException,
	ManualCheckoutRequiresRollbackException,
	NextInventoryMonthCompletedException,
	RollbackNotAvailableException
} from '@modules/inventory/domain/exceptions'
import { CheckOutInventoryAuditModel } from '@modules/inventory/domain/models/checkout-inventory-audit.model'
import * as closureSchedule from '@modules/inventory/domain/models/inventory-closure-schedule'
import { ManufacturingOrder, ManufacturingOrderSchema } from '@modules/order/schemas/manufacturing-order.schema'
import { InventoryAuditCheckoutPipelineBuilder } from '../../builders/inventory-audit-checkout-pipeline.builder'
import { MoInventoryAudit, MoInventoryAuditSchema } from '../../schemas/inventory-audit.schema'
import {
	InventoryAuditControl,
	InventoryAuditControlSchema,
	InventoryAuditOperationLock,
	InventoryAuditOperationLockSchema,
	InventoryAuditRollbackSnapshot,
	InventoryAuditRollbackSnapshotSchema,
	InventoryAuditWriteGuard,
	InventoryAuditWriteGuardSchema
} from '../../schemas/inventory-closure.schema'
import { guardInventoryAuditWrites } from '../inventory-audit-write-guard'
import { InventoryAuditRepository } from '../inventory-audit.repository'

jest.mock('@modules/inventory/domain/models/inventory-closure-schedule', () => {
	const actual = jest.requireActual('@modules/inventory/domain/models/inventory-closure-schedule')
	return { ...actual, inventoryClosureNow: jest.fn(actual.inventoryClosureNow) }
})
jest.mock('../inventory-audit-write-guard', () => {
	const actual = jest.requireActual('../inventory-audit-write-guard')
	return { ...actual, guardInventoryAuditWrites: jest.fn(actual.guardInventoryAuditWrites) }
})

const uri = process.env.INVENTORY_ROLLBACK_TEST_MONGO_URI

;(uri ? describe : describe.skip)('inventory checkout rollback', () => {
	let connection: mongoose.Connection
	let audits: mongoose.Model<any>
	let repository: InventoryAuditRepository
	let closure: InventoryClosureService
	let txHost: TransactionHost<TransactionalAdapterMongoose>
	const previous = format(subMonths(new Date(), 1), 'yyyy-MM')
	const current = format(new Date(), 'yyyy-MM')
	const reviewDay = new Date(new Date().getFullYear(), new Date().getMonth(), 2, 12)
	const ledger = {
		'8': {
			order_qty: 100,
			beginning_inventory_qty: 10,
			stocked_in_qty: 5,
			shipped_out_qty: 1,
			supplemental_stocked_in_qty: 3,
			supplemental_shipped_out_qty: 0
		}
	}

	beforeAll(async () => {
		connection = await mongoose
			.createConnection(uri, {
				dbName: `inventory_rollback_${randomUUID().replaceAll('-', '')}_test`
			})
			.asPromise()
		connection.model(ManufacturingOrder.name, ManufacturingOrderSchema)
		connection.model('FinishedGoodsEpc', new mongoose.Schema({}, { strict: false }))
		connection.model('StorageLocation', new mongoose.Schema({ name: String }))
		const daily = connection.model(DailyMoInventoryLedger.name, DailyMoInventoryLedgerSchema)
		const shipping = connection.model(DailyPoShippingProgress.name, DailyPoShippingProgressSchema)
		const control = connection.model(InventoryAuditControl.name, InventoryAuditControlSchema)
		const snapshot = connection.model(InventoryAuditRollbackSnapshot.name, InventoryAuditRollbackSnapshotSchema)
		const lock = connection.model(InventoryAuditOperationLock.name, InventoryAuditOperationLockSchema)
		const guard = connection.model(InventoryAuditWriteGuard.name, InventoryAuditWriteGuardSchema)
		audits = connection.model(MoInventoryAudit.name, MoInventoryAuditSchema)
		await audits.init()
		const adapter = new TransactionalAdapterMongoose({ mongooseConnectionToken: DATA_WAREHOUSE_CONNECTION })
		txHost = new TransactionHost({
			connectionName: DATA_WAREHOUSE_CONNECTION,
			...adapter.optionsFactory(connection)
		} as never)
		repository = new InventoryAuditRepository(
			txHost,
			audits,
			connection.model('ManufacturingOrder') as never,
			connection.model('FinishedGoodsEpc') as never,
			daily,
			shipping,
			control,
			snapshot,
			lock,
			guard
		)
		closure = new InventoryClosureService(repository)
	})

	afterAll(async () => {
		await connection?.close()
	})

	beforeEach(async () => {
		jest.mocked(closureSchedule.inventoryClosureNow).mockReturnValue(reviewDay)
		await audits.deleteMany({})
		await connection.model('ManufacturingOrder').deleteMany({})
		await connection.collection('manufacturing_orders').deleteMany({})
		await connection.collection('daily_mo_inventory_ledger').deleteMany({})
		await connection.collection('daily_po_shipping_progress').deleteMany({})
		await connection.model('FinishedGoodsEpc').deleteMany({})
		await connection.collection('inventory_audit_rollback_snapshot').deleteMany({})
		await connection.collection('inventory_audit_control').deleteMany({})
		await connection.collection('inventory_audit_write_guard').deleteMany({})
		await connection.collection('inventory_audit_operation_lock').deleteMany({})
	})

	afterEach(() => jest.clearAllMocks())

	it('matches the original pipeline when calculating from raw checkout data', async () => {
		const audit = { mo_no: 'MO-RAW', year_month: previous, inventory_closure_status: 'pending', size_ledger: ledger }
		const order = { mo_no: 'MO-RAW', order_qty: 100, size_ledger: { '8': { shipped_out_qty: 5 } } }
		const daily = {
			mo_no: 'MO-RAW',
			date: `${current}-01`,
			size_ledger: { '8': { stocked_in_qty: 7, total_return_tx: 2, total_recall_tx: 1 } }
		}
		const before = { date: `${previous}-01`, shipping_progress: { 'MO-RAW': { '8': 2 } } }
		const after = { date: `${current}-01`, shipping_progress: { 'MO-RAW': { '8': { shipped_out_qty: 4 } } } }
		await audits.collection.insertOne(audit)
		await connection.collection('manufacturing_orders').insertOne(order)
		await connection.collection('daily_mo_inventory_ledger').insertOne(daily)
		await connection.collection('daily_po_shipping_progress').insertMany([before, after])

		const expected = await audits.collection
			.aggregate(
				InventoryAuditCheckoutPipelineBuilder.build({
					checkoutMonth: previous,
					nextMonth: current,
					mergeOutput: false
				})
			)
			.toArray()
		const actual = CheckOutInventoryAuditModel.generateNextMonthRecords({
			nextMonth: current,
			includeCompletedOrders: false,
			audits: [{ ...audit, inventory_closure_status: 'pending' }],
			orders: [order],
			dailyStock: [daily],
			previousShipping: [before],
			currentShipping: [after]
		})
		expect(actual).toEqual(expected)
	})

	it('checks out using raw inbound and shipping records, including MO names beginning with $', async () => {
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 1, 12))
		const mo = '$MO-RAW'
		await audits.collection.insertOne({
			mo_no: mo,
			year_month: previous,
			inventory_closure_status: 'pending',
			size_ledger: ledger
		})
		await connection.collection('manufacturing_orders').insertOne({
			mo_no: mo,
			order_qty: 100,
			size_ledger: { '8': { shipped_out_qty: 5 } }
		})
		await connection.collection('daily_mo_inventory_ledger').insertOne({
			mo_no: mo,
			date: `${current}-01`,
			size_ledger: { '8': { stocked_in_qty: 7, total_return_tx: 2, total_recall_tx: 1 } }
		})
		await connection.collection('daily_po_shipping_progress').insertMany([
			{ date: `${previous}-01`, shipping_progress: { [mo]: { '8': 2 } } },
			{ date: `${current}-01`, shipping_progress: { [mo]: { '8': { shipped_out_qty: 4 } } } }
		])

		await closure.checkoutInventoryAudit(previous)
		const result = await audits.collection.findOne({ mo_no: mo, year_month: current })
		expect(result?.size_ledger['8']).toMatchObject({
			beginning_inventory_qty: 15,
			stocked_in_qty: 8,
			shipped_out_qty: 4,
			supplemental_stocked_in_qty: 0,
			supplemental_shipped_out_qty: 0
		})
	})

	it('matches the original pipeline when a daily ledger has no size data', async () => {
		const audit = {
			mo_no: 'MO-EMPTY',
			year_month: previous,
			inventory_closure_status: 'pending',
			size_ledger: ledger
		}
		await audits.collection.insertOne(audit)
		await connection.collection('daily_mo_inventory_ledger').insertOne({ mo_no: 'MO-EMPTY', date: `${current}-01` })
		const expected = await audits.collection
			.aggregate(
				InventoryAuditCheckoutPipelineBuilder.build({
					checkoutMonth: previous,
					nextMonth: current,
					mergeOutput: false
				})
			)
			.toArray()
		const actual = CheckOutInventoryAuditModel.generateNextMonthRecords({
			nextMonth: current,
			includeCompletedOrders: false,
			audits: await repository.getClosureRecords(previous),
			...(await repository.getCheckoutSources(previous, current, ['MO-EMPTY']))
		})
		expect(actual).toEqual(expected)
	})

	it('matches the original pipeline for a legacy audit with a missing quantity', async () => {
		await audits.collection.insertOne({
			mo_no: 'MO-LEGACY',
			year_month: previous,
			inventory_closure_status: 'pending',
			size_ledger: { '8': { ...ledger['8'], supplemental_stocked_in_qty: null } }
		})
		const expected = await audits.collection
			.aggregate(
				InventoryAuditCheckoutPipelineBuilder.build({
					checkoutMonth: previous,
					nextMonth: current,
					mergeOutput: false
				})
			)
			.toArray()
		const actual = CheckOutInventoryAuditModel.generateNextMonthRecords({
			nextMonth: current,
			includeCompletedOrders: false,
			audits: await repository.getClosureRecords(previous),
			...(await repository.getCheckoutSources(previous, current, ['MO-LEGACY']))
		})
		expect(actual).toEqual(expected)
	})

	it('preserves the original arithmetic ordering for fractional quantities', async () => {
		await audits.collection.insertOne({
			mo_no: 'MO-FRACTION',
			year_month: previous,
			inventory_closure_status: 'pending',
			size_ledger: {
				'8': {
					order_qty: 10,
					beginning_inventory_qty: 0.1,
					stocked_in_qty: 0.2,
					supplemental_stocked_in_qty: 0.3,
					shipped_out_qty: 0.1,
					supplemental_shipped_out_qty: 0.2
				}
			}
		})
		const expected = await audits.collection
			.aggregate(
				InventoryAuditCheckoutPipelineBuilder.build({
					checkoutMonth: previous,
					nextMonth: current,
					mergeOutput: false
				})
			)
			.toArray()
		const actual = CheckOutInventoryAuditModel.generateNextMonthRecords({
			nextMonth: current,
			includeCompletedOrders: false,
			audits: await repository.getClosureRecords(previous),
			...(await repository.getCheckoutSources(previous, current, ['MO-FRACTION']))
		})
		expect(actual).toEqual(expected)
	})

	it('matches the original pipeline when daily movements have widely different magnitudes', async () => {
		await audits.collection.insertOne({
			mo_no: 'MO-PRECISION',
			year_month: previous,
			inventory_closure_status: 'pending',
			size_ledger: ledger
		})
		await connection.collection('daily_mo_inventory_ledger').insertMany(
			[1e16, 1, -1e16].map((qty, index) => ({
				mo_no: 'MO-PRECISION',
				date: `${current}-0${index + 1}`,
				size_ledger: { '8': { stocked_in_qty: qty, total_return_tx: 0, total_recall_tx: 0 } }
			}))
		)
		const expected = await audits.collection
			.aggregate(
				InventoryAuditCheckoutPipelineBuilder.build({
					checkoutMonth: previous,
					nextMonth: current,
					mergeOutput: false
				})
			)
			.toArray()
		const actual = CheckOutInventoryAuditModel.generateNextMonthRecords({
			nextMonth: current,
			includeCompletedOrders: false,
			audits: await repository.getClosureRecords(previous),
			...(await repository.getCheckoutSources(previous, current, ['MO-PRECISION']))
		})
		expect(actual).toEqual(expected)
	})

	it('matches the original pipeline when summing fractional daily movements', async () => {
		await audits.collection.insertOne({
			mo_no: 'MO-DECIMALS',
			year_month: previous,
			inventory_closure_status: 'pending',
			size_ledger: ledger
		})
		await connection.collection('daily_mo_inventory_ledger').insertMany(
			[0.1, 0.2, 0.3].map((qty, index) => ({
				mo_no: 'MO-DECIMALS',
				date: `${current}-0${index + 1}`,
				size_ledger: { '8': { stocked_in_qty: qty, total_return_tx: 0, total_recall_tx: 0 } }
			}))
		)
		await connection.collection('daily_po_shipping_progress').insertMany(
			[previous, current].flatMap((month) =>
				[0.1, 0.2, 0.3].map((qty, index) => ({
					date: `${month}-0${index + 1}`,
					shipping_progress: { 'MO-DECIMALS': { '8': qty } }
				}))
			)
		)
		const expected = await audits.collection
			.aggregate(
				InventoryAuditCheckoutPipelineBuilder.build({
					checkoutMonth: previous,
					nextMonth: current,
					mergeOutput: false
				})
			)
			.toArray()
		const actual = CheckOutInventoryAuditModel.generateNextMonthRecords({
			nextMonth: current,
			includeCompletedOrders: false,
			audits: await repository.getClosureRecords(previous),
			...(await repository.getCheckoutSources(previous, current, ['MO-DECIMALS']))
		})
		expect(actual).toEqual(expected)
	})

	it('reopens the previous month and removes current audit records on day two', async () => {
		await audits.collection.insertMany([
			{
				mo_no: 'MO-1',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: new Date(),
				size_ledger: ledger
			},
			{ mo_no: 'MO-1', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])

		await txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous))

		expect((await audits.collection.findOne({ mo_no: 'MO-1', year_month: previous }))?.inventory_closure_status).toBe(
			'pending'
		)
		expect(await audits.collection.countDocuments({ year_month: current })).toBe(0)
	})

	it('does not allow rollback once the final closure day begins', async () => {
		await audits.collection.insertMany([
			{
				mo_no: 'MO-2',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: new Date(Date.now() - 3_601_000),
				size_ledger: ledger
			},
			{ mo_no: 'MO-2', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))

		await expect(
			txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous))
		).rejects.toBeInstanceOf(RollbackNotAvailableException)

		expect((await audits.collection.findOne({ mo_no: 'MO-2', year_month: previous }))?.inventory_closure_status).toBe(
			'completed'
		)
		expect(await audits.collection.countDocuments({ year_month: current })).toBe(1)
	})

	it('restores previous movements and the latest manual adjustment when checkout runs again', async () => {
		await audits.collection.insertMany([
			{
				mo_no: 'MO-3',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: new Date(),
				size_ledger: ledger
			},
			{ mo_no: 'MO-3', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])
		await txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous))
		await audits.collection.insertOne({
			mo_no: 'MO-3',
			year_month: current,
			inventory_closure_status: 'pending',
			size_ledger: {
				'8': {
					...ledger['8'],
					beginning_inventory_qty: 0,
					stocked_in_qty: 2,
					shipped_out_qty: 1,
					supplemental_stocked_in_qty: 1,
					supplemental_shipped_out_qty: 0
				}
			},
			supplemental_edit_fields: { '8': { supplemental_stocked_in_qty: true } }
		})

		await txHost.withTransaction(() => closure.checkoutInventoryAudit(previous))

		const result = await audits.collection.findOne({ mo_no: 'MO-3', year_month: current })
		expect(result?.inventory_closure_status).toBe('pending')
		expect(result?.size_ledger['8']).toMatchObject({
			beginning_inventory_qty: 17,
			stocked_in_qty: 7,
			shipped_out_qty: 2,
			supplemental_stocked_in_qty: 1,
			supplemental_shipped_out_qty: 0
		})
		expect((await audits.collection.findOne({ mo_no: 'MO-3', year_month: previous }))?.inventory_closure_status).toBe(
			'completed'
		)
		expect(
			await connection.collection('inventory_audit_rollback_snapshot').countDocuments({ rollback_month: previous })
		).toBe(0)
	})

	it('reports rollback eligibility only during the review day', async () => {
		await audits.collection.insertOne({
			mo_no: 'MO-4',
			year_month: previous,
			inventory_closure_status: 'completed',
			checked_out_at: new Date(),
			size_ledger: ledger,
			storage_locations: []
		})
		expect((await repository.getMonthlyInventoryAudit(previous)).isRollbackEligible).toBe(true)
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))
		expect((await repository.getMonthlyInventoryAudit(previous)).isRollbackEligible).toBe(false)
	})

	it('shows saved current-month balances and accepts a newer adjustment while checkout is rolled back', async () => {
		const location = new mongoose.Types.ObjectId()
		await connection.model('StorageLocation').collection.insertOne({ _id: location, name: 'A' })
		await audits.collection.insertMany([
			{
				mo_no: 'MO-5',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: new Date(),
				size_ledger: { '8': { ...ledger['8'], stocked_in_qty: 9 } },
				storage_locations: []
			},
			{
				mo_no: 'MO-5',
				year_month: current,
				inventory_closure_status: 'pending',
				size_ledger: ledger,
				storage_locations: [location]
			}
		])
		await txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous))

		const report = await repository.getMonthlyInventoryAudit(current, ['MO-5'])
		expect(report.values[0].total_stocked_in_qty).toBe(5)
		expect(report.values[0].total_supplemental_qty).toBe(3)

		await txHost.withTransaction(() =>
			repository.saveSupplementalQty(
				{ mo_no: 'MO-5', year_month: current },
				{ 'size_ledger.8.supplemental_stocked_in_qty': 1 },
				new mongoose.Types.ObjectId()
			)
		)
		await txHost.withTransaction(() => closure.checkoutInventoryAudit(previous))
		const restored = await audits.collection.findOne({ mo_no: 'MO-5', year_month: current })
		expect(restored?.size_ledger['8']).toMatchObject({
			stocked_in_qty: 5,
			shipped_out_qty: 1,
			supplemental_stocked_in_qty: 1
		})
		expect(restored?.storage_locations).toEqual([location])
	})

	it('allows only one of two concurrent rollback requests to succeed', async () => {
		await audits.collection.insertMany([
			{
				mo_no: 'MO-6',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: new Date(),
				size_ledger: ledger
			},
			{ mo_no: 'MO-6', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])

		const results = await Promise.allSettled([
			txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous)),
			txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous))
		])

		expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
		expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
		expect(
			await connection.collection('inventory_audit_rollback_snapshot').countDocuments({ rollback_month: previous })
		).toBe(1)
		expect((await audits.collection.findOne({ mo_no: 'MO-6', year_month: previous }))?.inventory_closure_status).toBe(
			'pending'
		)
	})

	it('keeps the snapshot if checkout cannot complete', async () => {
		await audits.collection.insertMany([
			{
				mo_no: 'MO-7',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: new Date(),
				size_ledger: ledger
			},
			{ mo_no: 'MO-7', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])
		await txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous))
		await audits.collection.updateOne(
			{ mo_no: 'MO-7', year_month: previous },
			{ $set: { inventory_closure_status: 'completed' } }
		)

		await expect(txHost.withTransaction(() => closure.checkoutInventoryAudit(previous))).rejects.toBeInstanceOf(
			InventoryNotEligibleForCheckoutException
		)
		expect(
			await connection.collection('inventory_audit_rollback_snapshot').countDocuments({ rollback_month: previous })
		).toBe(1)
		expect(await audits.collection.countDocuments({ year_month: current })).toBe(0)
	})

	it('rejects edits to a previous month on day three even if automatic checkout has not run yet', async () => {
		await audits.collection.insertOne({
			mo_no: 'MO-EDIT',
			year_month: previous,
			inventory_closure_status: 'pending',
			size_ledger: ledger
		})
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))

		await expect(
			txHost.withTransaction(() =>
				repository.saveSupplementalQty(
					{ mo_no: 'MO-EDIT', year_month: previous },
					{ 'size_ledger.8.supplemental_stocked_in_qty': 1 },
					new mongoose.Types.ObjectId()
				)
			)
		).rejects.toBeInstanceOf(ConflictException)
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-EDIT', year_month: previous }))?.size_ledger['8']
				.supplemental_stocked_in_qty
		).toBe(3)
	})

	it('preserves a stock movement racing with rollback', async () => {
		await audits.collection.insertMany([
			{
				mo_no: 'MO-8',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: new Date(),
				size_ledger: ledger
			},
			{ mo_no: 'MO-8', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])

		await Promise.all([
			txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous)),
			txHost.withTransaction(async () => {
				const session = txHost.tx
				await guardInventoryAuditWrites(
					connection.model(InventoryAuditWriteGuard.name),
					session,
					[current],
					['MO-8']
				)
				await audits.collection.updateOne(
					{ mo_no: 'MO-8', year_month: current },
					{
						$setOnInsert: {
							inventory_closure_status: 'pending',
							'size_ledger.8.order_qty': 100,
							'size_ledger.8.beginning_inventory_qty': 0,
							'size_ledger.8.shipped_out_qty': 0,
							'size_ledger.8.supplemental_stocked_in_qty': 0,
							'size_ledger.8.supplemental_shipped_out_qty': 0
						},
						$inc: { 'size_ledger.8.stocked_in_qty': 2 }
					},
					{ session, upsert: true }
				)
			})
		])
		await txHost.withTransaction(() => closure.checkoutInventoryAudit(previous))

		const restored = await audits.collection.findOne({ mo_no: 'MO-8', year_month: current })
		expect(restored?.size_ledger['8'].stocked_in_qty).toBe(7)
	})

	it('preserves a real inventory movement that races with rollback', async () => {
		await connection.model('ManufacturingOrder').collection.insertOne({
			mo_no: 'MO-REAL-RACE',
			size_ledger: { '8': { order_qty: 100 } }
		})
		await audits.collection.insertMany([
			{
				mo_no: 'MO-REAL-RACE',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: reviewDay,
				size_ledger: ledger
			},
			{ mo_no: 'MO-REAL-RACE', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])

		await Promise.all([
			closure.rollbackCheckoutInventoryAudit(previous),
			txHost.withTransaction(() =>
				repository.updateInventoryAuditFluctuation({
					mo_no: 'MO-REAL-RACE',
					size_ledger: { '8': { stocked_in_qty: 2, shipped_out_qty: 1, total_recall_tx: 0, total_return_tx: 0 } }
				})
			)
		])
		await closure.checkoutInventoryAudit(previous)

		const restored = await audits.collection.findOne({ mo_no: 'MO-REAL-RACE', year_month: current })
		expect(restored?.size_ledger['8']).toMatchObject({ stocked_in_qty: 7, shipped_out_qty: 2 })
	})

	it('preserves a real inventory movement that races with checkout', async () => {
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 1, 12))
		await connection.model('ManufacturingOrder').collection.insertOne({
			mo_no: 'MO-CHECKOUT-RACE',
			size_ledger: { '8': { order_qty: 100 } }
		})
		await audits.collection.insertMany([
			{ mo_no: 'MO-CHECKOUT-RACE', year_month: previous, inventory_closure_status: 'pending', size_ledger: ledger },
			{ mo_no: 'MO-CHECKOUT-RACE', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])

		await Promise.all([
			closure.checkoutInventoryAudit(previous),
			txHost.withTransaction(() =>
				repository.updateInventoryAuditFluctuation({
					mo_no: 'MO-CHECKOUT-RACE',
					size_ledger: { '8': { stocked_in_qty: 2, shipped_out_qty: 1, total_recall_tx: 0, total_return_tx: 0 } }
				})
			)
		])

		const result = await audits.collection.findOne({ mo_no: 'MO-CHECKOUT-RACE', year_month: current })
		expect(result?.size_ledger['8']).toMatchObject({ stocked_in_qty: 7, shipped_out_qty: 2 })
	})

	it('allows concurrent stock movements when a monthly guard is first created', async () => {
		const mo = `MO-${randomUUID()}`
		await Promise.all(
			Array.from({ length: 5 }, () =>
				txHost.withTransaction(async () => {
					const session = txHost.tx
					await guardInventoryAuditWrites(
						connection.model(InventoryAuditWriteGuard.name),
						session,
						[current],
						[mo]
					)
					await audits.collection.updateOne(
						{ mo_no: mo, year_month: current },
						{
							$inc: { 'size_ledger.8.stocked_in_qty': 1 },
							$setOnInsert: { inventory_closure_status: 'pending' }
						},
						{ session, upsert: true }
					)
				})
			)
		)
		expect(
			(await audits.collection.findOne({ mo_no: mo, year_month: current }))?.size_ledger['8'].stocked_in_qty
		).toBe(5)
	})

	it('does not close a rollback early on day two, but automatically closes it on day three', async () => {
		await audits.collection.insertMany([
			{
				mo_no: 'MO-9',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: reviewDay,
				size_ledger: ledger
			},
			{ mo_no: 'MO-9', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])
		await txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous))

		await txHost.withTransaction(() => closure.checkoutInventoryAudit(previous, 'automatic'))
		expect((await audits.collection.findOne({ mo_no: 'MO-9', year_month: previous }))?.inventory_closure_status).toBe(
			'pending'
		)

		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))
		await txHost.withTransaction(() => closure.checkoutInventoryAudit(previous, 'automatic'))
		expect((await audits.collection.findOne({ mo_no: 'MO-9', year_month: previous }))?.inventory_closure_status).toBe(
			'completed'
		)
		await expect(
			txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous))
		).rejects.toBeInstanceOf(RollbackNotAvailableException)
	})

	it('allows another rollback after re-checkout during the review day', async () => {
		await audits.collection.insertMany([
			{
				mo_no: 'MO-REPEAT',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: reviewDay,
				size_ledger: ledger
			},
			{ mo_no: 'MO-REPEAT', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])
		await closure.rollbackCheckoutInventoryAudit(previous)
		await closure.checkoutInventoryAudit(previous)
		expect((await repository.getMonthlyInventoryAudit(previous)).isRollbackEligible).toBe(true)
		await closure.rollbackCheckoutInventoryAudit(previous)
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-REPEAT', year_month: previous }))?.inventory_closure_status
		).toBe('pending')
		await closure.checkoutInventoryAudit(previous)
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-REPEAT', year_month: previous }))?.inventory_closure_status
		).toBe('completed')
	})

	it('checks out a missed day-one closure, waits through review, then catches up on day three', async () => {
		await audits.collection.insertMany([
			{ mo_no: 'MO-10', year_month: previous, inventory_closure_status: 'pending', size_ledger: ledger },
			{ mo_no: 'MO-10', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])

		await expect(closure.checkoutInventoryAudit(previous)).rejects.toBeInstanceOf(
			ManualCheckoutRequiresRollbackException
		)
		await closure.runScheduledCheckout()
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-10', year_month: previous }))?.inventory_closure_status
		).toBe('completed')
		await txHost.withTransaction(() => closure.rollbackCheckoutInventoryAudit(previous))
		await closure.runScheduledCheckout()
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-10', year_month: previous }))?.inventory_closure_status
		).toBe('pending')

		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))
		await closure.runScheduledCheckout()
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-10', year_month: previous }))?.inventory_closure_status
		).toBe('completed')
	})

	it('catches up from the oldest pending month without losing later movements or adjustments', async () => {
		const oldest = format(subMonths(reviewDay, 2), 'yyyy-MM')
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))
		await audits.collection.insertMany([
			{ mo_no: 'MO-CATCHUP', year_month: oldest, inventory_closure_status: 'pending', size_ledger: ledger },
			{
				mo_no: 'MO-CATCHUP',
				year_month: previous,
				inventory_closure_status: 'pending',
				size_ledger: { '8': { ...ledger['8'], supplemental_stocked_in_qty: 9 } }
			},
			{
				mo_no: 'MO-CATCHUP',
				year_month: current,
				inventory_closure_status: 'pending',
				size_ledger: { '8': { ...ledger['8'], supplemental_stocked_in_qty: 8 } }
			}
		])

		await closure.runScheduledCheckout()

		const records = await audits.collection.find({ mo_no: 'MO-CATCHUP' }).toArray()
		const byMonth = new Map(records.map((record) => [record.year_month, record]))
		expect(byMonth.get(oldest)?.inventory_closure_status).toBe('completed')
		expect(byMonth.get(previous)?.inventory_closure_status).toBe('completed')
		expect(byMonth.get(previous)?.size_ledger['8']).toMatchObject({
			beginning_inventory_qty: 17,
			stocked_in_qty: 5,
			shipped_out_qty: 1,
			supplemental_stocked_in_qty: 9
		})
		expect(byMonth.get(current)?.size_ledger['8']).toMatchObject({
			beginning_inventory_qty: 30,
			stocked_in_qty: 5,
			shipped_out_qty: 1,
			supplemental_stocked_in_qty: 8
		})
	})

	it('catches up older months on day one without closing the previous month early', async () => {
		const oldest = format(subMonths(reviewDay, 2), 'yyyy-MM')
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 1))
		await audits.collection.insertMany([
			{ mo_no: 'MO-DAY-ONE', year_month: oldest, inventory_closure_status: 'pending', size_ledger: ledger },
			{ mo_no: 'MO-DAY-ONE', year_month: previous, inventory_closure_status: 'pending', size_ledger: ledger }
		])

		await closure.runScheduledCheckout()

		expect(
			(await audits.collection.findOne({ mo_no: 'MO-DAY-ONE', year_month: oldest }))?.inventory_closure_status
		).toBe('completed')
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-DAY-ONE', year_month: previous }))?.inventory_closure_status
		).toBe('pending')
	})

	it('carries forward historical balances even if an order has since been fully shipped', async () => {
		const oldest = format(subMonths(reviewDay, 2), 'yyyy-MM')
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 1))
		await connection.collection('manufacturing_orders').insertOne({
			mo_no: 'MO-HISTORICAL',
			order_qty: 100,
			size_ledger: { '8': { shipped_out_qty: 100 } }
		})
		await audits.collection.insertMany([
			{ mo_no: 'MO-HISTORICAL', year_month: oldest, inventory_closure_status: 'pending', size_ledger: ledger },
			{ mo_no: 'MO-HISTORICAL', year_month: previous, inventory_closure_status: 'pending', size_ledger: ledger }
		])

		await closure.runScheduledCheckout()

		expect(
			(await audits.collection.findOne({ mo_no: 'MO-HISTORICAL', year_month: previous }))?.size_ledger['8']
				.beginning_inventory_qty
		).toBe(17)
	})

	it('stops catch-up before changing an already completed later month', async () => {
		const oldest = format(subMonths(reviewDay, 2), 'yyyy-MM')
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))
		await audits.collection.insertMany([
			{ mo_no: 'MO-STOP', year_month: oldest, inventory_closure_status: 'pending', size_ledger: ledger },
			{ mo_no: 'MO-STOP', year_month: previous, inventory_closure_status: 'completed', size_ledger: ledger }
		])

		await expect(closure.runScheduledCheckout()).rejects.toBeInstanceOf(NextInventoryMonthCompletedException)
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-STOP', year_month: oldest }))?.inventory_closure_status
		).toBe('pending')
		expect((await audits.collection.findOne({ mo_no: 'MO-STOP', year_month: previous }))?.size_ledger).toEqual(ledger)
	})

	it('catches up older pending months while preserving an active rollback for day three', async () => {
		const oldest = format(subMonths(reviewDay, 2), 'yyyy-MM')
		await audits.collection.insertMany([
			{ mo_no: 'MO-ROLLBACK-GAP', year_month: oldest, inventory_closure_status: 'pending', size_ledger: ledger },
			{
				mo_no: 'MO-ROLLBACK-GAP',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: reviewDay,
				size_ledger: ledger
			},
			{ mo_no: 'MO-ROLLBACK-GAP', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])
		await closure.rollbackCheckoutInventoryAudit(previous)

		await closure.runScheduledCheckout()

		expect(
			(await audits.collection.findOne({ mo_no: 'MO-ROLLBACK-GAP', year_month: oldest }))?.inventory_closure_status
		).toBe('completed')
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-ROLLBACK-GAP', year_month: previous }))?.inventory_closure_status
		).toBe('pending')
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))
		await closure.runScheduledCheckout()

		expect(
			(await audits.collection.findOne({ mo_no: 'MO-ROLLBACK-GAP', year_month: previous }))?.inventory_closure_status
		).toBe('completed')
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-ROLLBACK-GAP', year_month: current }))?.size_ledger['8']
				.beginning_inventory_qty
		).toBe(24)
	})

	it('rejects manual checkout while an earlier month is pending', async () => {
		const oldest = format(subMonths(reviewDay, 2), 'yyyy-MM')
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 1))
		await audits.collection.insertMany([
			{ mo_no: 'MO-ORDER', year_month: oldest, inventory_closure_status: 'pending', size_ledger: ledger },
			{ mo_no: 'MO-ORDER', year_month: previous, inventory_closure_status: 'pending', size_ledger: ledger }
		])

		await expect(closure.checkoutInventoryAudit(previous)).rejects.toBeInstanceOf(
			EarlierInventoryMonthPendingException
		)
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-ORDER', year_month: previous }))?.inventory_closure_status
		).toBe('pending')
	})

	it.each(['checkout', 'rollback'] as const)('rejects a concurrent %s request immediately', async (action) => {
		await audits.collection.insertMany([
			{
				mo_no: 'MO-11',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: reviewDay,
				size_ledger: ledger
			},
			{ mo_no: 'MO-11', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])
		let unblock: () => void = () => undefined
		let notifyReady: () => void = () => undefined
		const blocked = new Promise<void>((resolve) => {
			unblock = resolve
		})
		const ready = new Promise<void>((resolve) => {
			notifyReady = resolve
		})
		const actual = jest.requireActual<typeof import('../inventory-audit-write-guard')>(
			'../inventory-audit-write-guard'
		)
		jest.mocked(guardInventoryAuditWrites).mockImplementationOnce(async (...args) => {
			notifyReady()
			await blocked
			await actual.guardInventoryAuditWrites(...args)
		})
		const first = closure.rollbackCheckoutInventoryAudit(previous)
		await ready
		let second: Promise<unknown> | undefined
		try {
			expect((await repository.getMonthlyInventoryAudit(previous)).isRollbackEligible).toBe(false)
			second =
				action === 'checkout'
					? closure.checkoutInventoryAudit(previous)
					: closure.rollbackCheckoutInventoryAudit(previous)
			const outcome = await Promise.race([
				second.then(
					() => 'fulfilled',
					(error: unknown) => error
				),
				new Promise<string>((resolve) => setTimeout(() => resolve('timed out'), 1000))
			])
			expect(outcome).toBeInstanceOf(DuplicatedCheckoutProcessException)
		} finally {
			unblock()
			await first
			await second?.catch(() => undefined)
		}
	})

	it('aborts a rollback if its expired lock is taken over before commit', async () => {
		await audits.collection.insertMany([
			{
				mo_no: 'MO-12',
				year_month: previous,
				inventory_closure_status: 'completed',
				checked_out_at: reviewDay,
				size_ledger: ledger
			},
			{ mo_no: 'MO-12', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])
		let unblock: () => void = () => undefined
		let notifyReady: () => void = () => undefined
		const blocked = new Promise<void>((resolve) => {
			unblock = resolve
		})
		const ready = new Promise<void>((resolve) => {
			notifyReady = resolve
		})
		const actual = jest.requireActual<typeof import('../inventory-audit-write-guard')>(
			'../inventory-audit-write-guard'
		)
		jest.mocked(guardInventoryAuditWrites).mockImplementationOnce(async (...args) => {
			notifyReady()
			await blocked
			await actual.guardInventoryAuditWrites(...args)
		})
		const operation = closure.rollbackCheckoutInventoryAudit(previous)
		await ready
		await connection
			.collection('inventory_audit_operation_lock')
			.updateOne(
				{ _id: 'checkout' as any },
				{ $set: { owner: 'new-owner', expires_at: new Date(Date.now() + 300_000) } }
			)
		unblock()

		await expect(operation).rejects.toBeInstanceOf(ClosureLockExpiredException)
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-12', year_month: previous }))?.inventory_closure_status
		).toBe('completed')
		expect(await audits.collection.countDocuments({ year_month: current })).toBe(1)
		expect(
			await connection.collection('inventory_audit_rollback_snapshot').countDocuments({ rollback_month: previous })
		).toBe(0)
	})
})
