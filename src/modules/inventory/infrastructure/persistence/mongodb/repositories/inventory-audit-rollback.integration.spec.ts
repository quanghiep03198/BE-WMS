import { TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { ConflictException } from '@nestjs/common'
import { format, subMonths } from 'date-fns'
import mongoose from 'mongoose'
import { randomUUID } from 'node:crypto'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import * as closureSchedule from '@modules/inventory/domain/models/inventory-closure-schedule'
import { MoInventoryAudit, MoInventoryAuditSchema } from '../schemas/inventory-audit.schema'
import { guardInventoryAuditWrites } from './inventory-audit-write-guard'
import { InventoryAuditRepository } from './inventory-audit.repository'

jest.mock('@modules/inventory/domain/models/inventory-closure-schedule', () => {
	const actual = jest.requireActual('@modules/inventory/domain/models/inventory-closure-schedule')
	return { ...actual, inventoryClosureNow: jest.fn(actual.inventoryClosureNow) }
})
jest.mock('./inventory-audit-write-guard', () => {
	const actual = jest.requireActual('./inventory-audit-write-guard')
	return { ...actual, guardInventoryAuditWrites: jest.fn(actual.guardInventoryAuditWrites) }
})

const uri = process.env.INVENTORY_ROLLBACK_TEST_MONGO_URI

;(uri ? describe : describe.skip)('inventory checkout rollback', () => {
	let connection: mongoose.Connection
	let audits: mongoose.Model<any>
	let repository: InventoryAuditRepository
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
			.createConnection(uri!, {
				dbName: `inventory_rollback_${randomUUID().replaceAll('-', '')}_test`
			})
			.asPromise()
		connection.model('ManufacturingOrder', new mongoose.Schema({ mo_no: String }, { strict: false }))
		connection.model('FinishedGoodsEpc', new mongoose.Schema({}, { strict: false }))
		connection.model('StorageLocation', new mongoose.Schema({ name: String }))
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
			{} as never
		)
	})

	afterAll(async () => {
		await connection?.close()
	})

	beforeEach(async () => {
		jest.mocked(closureSchedule.inventoryClosureNow).mockReturnValue(reviewDay)
		await audits.deleteMany({})
		await connection.model('ManufacturingOrder').deleteMany({})
		await connection.collection('manufacturing_orders').deleteMany({})
		await connection.model('FinishedGoodsEpc').deleteMany({})
		await connection.collection('inventory_audit_rollback_snapshot').deleteMany({})
		await connection.collection('inventory_audit_control').deleteMany({})
		await connection.collection('inventory_audit_write_guard').deleteMany({})
		await connection.collection('inventory_audit_operation_lock').deleteMany({})
	})

	afterEach(() => jest.clearAllMocks())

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

		await txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous))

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
			txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous))
		).rejects.toBeInstanceOf(ConflictException)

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
		await txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous))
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

		await txHost.withTransaction(() => repository.checkoutInventoryAudit(previous))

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
		expect((await repository.getMonthlyInventoryAudit(previous)).canRollback).toBe(true)
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))
		expect((await repository.getMonthlyInventoryAudit(previous)).canRollback).toBe(false)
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
		await txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous))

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
		await txHost.withTransaction(() => repository.checkoutInventoryAudit(previous))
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
			txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous)),
			txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous))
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
		await txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous))
		await audits.collection.updateOne(
			{ mo_no: 'MO-7', year_month: previous },
			{ $set: { inventory_closure_status: 'completed' } }
		)

		await expect(txHost.withTransaction(() => repository.checkoutInventoryAudit(previous))).rejects.toBeInstanceOf(
			ConflictException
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
			txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous)),
			txHost.withTransaction(async () => {
				const session = txHost.tx
				await guardInventoryAuditWrites(connection, session, [current], ['MO-8'])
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
		await txHost.withTransaction(() => repository.checkoutInventoryAudit(previous))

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
			repository.rollbackCheckoutInventoryAudit(previous),
			txHost.withTransaction(() =>
				repository.updateInventoryAuditFluctuation({
					mo_no: 'MO-REAL-RACE',
					size_ledger: { '8': { stocked_in_qty: 2, shipped_out_qty: 1 } }
				})
			)
		])
		await repository.checkoutInventoryAudit(previous)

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
			repository.checkoutInventoryAudit(previous),
			txHost.withTransaction(() =>
				repository.updateInventoryAuditFluctuation({
					mo_no: 'MO-CHECKOUT-RACE',
					size_ledger: { '8': { stocked_in_qty: 2, shipped_out_qty: 1 } }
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
					await guardInventoryAuditWrites(connection, session, [current], [mo])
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
		await txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous))

		await txHost.withTransaction(() => repository.checkoutInventoryAudit(previous, 'automatic'))
		expect((await audits.collection.findOne({ mo_no: 'MO-9', year_month: previous }))?.inventory_closure_status).toBe(
			'pending'
		)

		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))
		await txHost.withTransaction(() => repository.checkoutInventoryAudit(previous, 'automatic'))
		expect((await audits.collection.findOne({ mo_no: 'MO-9', year_month: previous }))?.inventory_closure_status).toBe(
			'completed'
		)
		await expect(
			txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous))
		).rejects.toBeInstanceOf(ConflictException)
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
		await repository.rollbackCheckoutInventoryAudit(previous)
		await repository.checkoutInventoryAudit(previous)
		expect((await repository.getMonthlyInventoryAudit(previous)).canRollback).toBe(true)
		await repository.rollbackCheckoutInventoryAudit(previous)
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-REPEAT', year_month: previous }))?.inventory_closure_status
		).toBe('pending')
		await repository.checkoutInventoryAudit(previous)
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-REPEAT', year_month: previous }))?.inventory_closure_status
		).toBe('completed')
	})

	it('checks out a missed day-one closure, waits through review, then catches up on day three', async () => {
		await audits.collection.insertMany([
			{ mo_no: 'MO-10', year_month: previous, inventory_closure_status: 'pending', size_ledger: ledger },
			{ mo_no: 'MO-10', year_month: current, inventory_closure_status: 'pending', size_ledger: ledger }
		])

		await expect(repository.checkoutInventoryAudit(previous)).rejects.toBeInstanceOf(ConflictException)
		await repository.runScheduledCheckout()
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-10', year_month: previous }))?.inventory_closure_status
		).toBe('completed')
		await txHost.withTransaction(() => repository.rollbackCheckoutInventoryAudit(previous))
		await repository.runScheduledCheckout()
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-10', year_month: previous }))?.inventory_closure_status
		).toBe('pending')

		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))
		await repository.runScheduledCheckout()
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

		await repository.runScheduledCheckout()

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

		await repository.runScheduledCheckout()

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

		await repository.runScheduledCheckout()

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

		await expect(repository.runScheduledCheckout()).rejects.toBeInstanceOf(ConflictException)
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
		await repository.rollbackCheckoutInventoryAudit(previous)

		await repository.runScheduledCheckout()

		expect(
			(await audits.collection.findOne({ mo_no: 'MO-ROLLBACK-GAP', year_month: oldest }))?.inventory_closure_status
		).toBe('completed')
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-ROLLBACK-GAP', year_month: previous }))?.inventory_closure_status
		).toBe('pending')
		jest
			.mocked(closureSchedule.inventoryClosureNow)
			.mockReturnValue(new Date(reviewDay.getFullYear(), reviewDay.getMonth(), 3))
		await repository.runScheduledCheckout()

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

		await expect(repository.checkoutInventoryAudit(previous)).rejects.toBeInstanceOf(ConflictException)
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
		const actual = jest.requireActual<typeof import('./inventory-audit-write-guard')>('./inventory-audit-write-guard')
		jest.mocked(guardInventoryAuditWrites).mockImplementationOnce(async (...args) => {
			notifyReady()
			await blocked
			await actual.guardInventoryAuditWrites(...args)
		})
		const first = repository.rollbackCheckoutInventoryAudit(previous)
		await ready
		let second: Promise<unknown> | undefined
		try {
			expect((await repository.getMonthlyInventoryAudit(previous)).canRollback).toBe(false)
			second =
				action === 'checkout'
					? repository.checkoutInventoryAudit(previous)
					: repository.rollbackCheckoutInventoryAudit(previous)
			const outcome = await Promise.race([
				second.then(
					() => 'fulfilled',
					(error: unknown) => error
				),
				new Promise<string>((resolve) => setTimeout(() => resolve('timed out'), 1000))
			])
			expect(outcome).toBeInstanceOf(ConflictException)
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
		const actual = jest.requireActual<typeof import('./inventory-audit-write-guard')>('./inventory-audit-write-guard')
		jest.mocked(guardInventoryAuditWrites).mockImplementationOnce(async (...args) => {
			notifyReady()
			await blocked
			await actual.guardInventoryAuditWrites(...args)
		})
		const operation = repository.rollbackCheckoutInventoryAudit(previous)
		await ready
		await connection
			.collection('inventory_audit_operation_lock')
			.updateOne({ _id: 'checkout' }, { $set: { owner: 'new-owner', expires_at: new Date(Date.now() + 300_000) } })
		unblock()

		await expect(operation).rejects.toBeInstanceOf(ConflictException)
		expect(
			(await audits.collection.findOne({ mo_no: 'MO-12', year_month: previous }))?.inventory_closure_status
		).toBe('completed')
		expect(await audits.collection.countDocuments({ year_month: current })).toBe(1)
		expect(
			await connection.collection('inventory_audit_rollback_snapshot').countDocuments({ rollback_month: previous })
		).toBe(0)
	})
})
