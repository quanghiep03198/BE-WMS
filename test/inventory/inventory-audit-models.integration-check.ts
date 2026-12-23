import mongoose, { type ClientSession, type Collection, type Connection } from 'mongoose'
import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { networkInterfaces } from 'node:os'

import {
	DailyMoInventoryLedger,
	DailyMoInventoryLedgerSchema
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/daily-mo-inventory-ledger.schema'
import {
	DailyPoShippingProgress,
	DailyPoShippingProgressSchema
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/daily-po-shipping-progress.schema'
import { ClosureLockExpiredException, DuplicatedCheckoutProcessException } from '@modules/inventory/domain/exceptions'
import { InventoryAuditRepository } from '@modules/inventory/infrastructure/persistence/mongodb/repositories/inventory-audit.repository'
import {
	MoInventoryAudit,
	MoInventoryAuditSchema
} from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema'
import {
	InventoryAuditControl,
	InventoryAuditControlSchema,
	InventoryAuditOperationLock,
	InventoryAuditOperationLockSchema,
	InventoryAuditRollbackSnapshot,
	InventoryAuditRollbackSnapshotSchema,
	InventoryAuditWriteGuard,
	InventoryAuditWriteGuardSchema
} from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-closure.schema'
import { ManufacturingOrder, ManufacturingOrderSchema } from '@modules/order/schemas/manufacturing-order.schema'
import { assertInventoryTestMongoUri } from './inventory-test-mongo-safety'

const uri = 'mongodb://127.0.0.1:27017/data_warehouse_test?directConnection=true'

interface TestLock {
	_id: string
	test_marker?: string
	owner?: string
	expires_at?: Date
	fenced_at?: Date
}

async function removeTestLock(locks: Collection<TestLock>, marker: string): Promise<void> {
	const removed = await locks.deleteOne({ _id: 'checkout', test_marker: marker, owner: { $exists: false } })
	if (removed.deletedCount !== 1) throw new Error('Test lock was not safely released')
}

describe('inventory audit model integration', () => {
	let connection: Connection
	let session: ClientSession
	let repository: InventoryAuditRepository
	const modelSessions = new Map<string, ClientSession | undefined>()
	const lockSessions: Array<ClientSession | undefined> = []

	beforeAll(async () => {
		assertInventoryTestMongoUri(uri)
		connection = await mongoose
			.createConnection(uri, {
				autoCreate: false,
				autoIndex: false,
				serverSelectionTimeoutMS: 3000
			})
			.asPromise()
		if (connection.name !== 'data_warehouse_test') throw new Error('Unsafe inventory test database')
		const hello = await connection.db.admin().command({ hello: 1 })
		const local = new Set([
			'127.0.0.1',
			'::1',
			...Object.values(networkInterfaces())
				.flat()
				.filter(Boolean)
				.map(({ address }) => address)
		])
		const members: string[] = [...(hello.hosts ?? []), ...(hello.passives ?? []), ...(hello.arbiters ?? [])]
		if (!hello.setName || members.length === 0) throw new Error('Inventory test database requires a replica set')
		for (const member of members) {
			const addresses = await lookup(member.replace(/:\d+$/, ''), { all: true })
			if (addresses.some(({ address }) => !local.has(address))) throw new Error('Non-local replica set member')
		}
		session = await connection.startSession()
		const auditSchema = MoInventoryAuditSchema.clone()
		auditSchema.pre('find', function () {
			modelSessions.set('audit', this.getOptions().session)
		})
		const audit = connection.model(MoInventoryAudit.name, auditSchema)
		const orderSchema = ManufacturingOrderSchema.clone()
		orderSchema.pre('find', function () {
			modelSessions.set('orders', this.getOptions().session)
		})
		const dailySchema = DailyMoInventoryLedgerSchema.clone()
		dailySchema.pre('find', function () {
			modelSessions.set('dailyStock', this.getOptions().session)
		})
		const shippingSchema = DailyPoShippingProgressSchema.clone()
		shippingSchema.pre('aggregate', function () {
			modelSessions.set('shipping', this.options.session)
		})
		const order = connection.model(ManufacturingOrder.name, orderSchema)
		const daily = connection.model(DailyMoInventoryLedger.name, dailySchema)
		const shipping = connection.model(DailyPoShippingProgress.name, shippingSchema)
		const controlSchema = InventoryAuditControlSchema.clone()
		controlSchema.pre('findOne', function () {
			modelSessions.set('control', this.getOptions().session)
		})
		const snapshotSchema = InventoryAuditRollbackSnapshotSchema.clone()
		snapshotSchema.pre('find', function () {
			modelSessions.set('snapshot', this.getOptions().session)
		})
		const lockSchema = InventoryAuditOperationLockSchema.clone()
		lockSchema.pre('updateOne', function () {
			lockSessions.push(this.getOptions().session)
		})
		const control = connection.model(InventoryAuditControl.name, controlSchema)
		const snapshot = connection.model(InventoryAuditRollbackSnapshot.name, snapshotSchema)
		const lock = connection.model(InventoryAuditOperationLock.name, lockSchema)
		const guard = connection.model(InventoryAuditWriteGuard.name, InventoryAuditWriteGuardSchema)
		repository = Reflect.construct(InventoryAuditRepository, [
			{ tx: session },
			audit,
			order,
			undefined,
			daily,
			shipping,
			control,
			snapshot,
			lock,
			guard
		])
	})

	it('writes control and guard records using the transaction without committing them', async () => {
		const controls = connection.collection<{ _id: string }>('inventory_audit_control')
		const guards = connection.collection<{ _id: string }>('inventory_audit_write_guard')
		const month = `TEST-${randomUUID()}`
		if (await controls.findOne({ _id: 'checkout' }))
			throw new Error('Existing checkout control; refusing to alter it')
		const guard = connection.model(InventoryAuditWriteGuard.name)
		const bulkWrite = jest.spyOn(guard, 'bulkWrite')
		session.startTransaction()
		try {
			await repository.prepareClosure([month])
			expect(await controls.findOne({ _id: 'checkout' }, { session })).not.toBeNull()
			expect(await guards.countDocuments({ _id: { $regex: `^${month}:` } }, { session })).toBeGreaterThan(0)
			expect(await controls.findOne({ _id: 'checkout' })).toBeNull()
			expect(bulkWrite).toHaveBeenCalled()
		} finally {
			await session.abortTransaction()
			bulkWrite.mockRestore()
		}
		expect(await guards.countDocuments({ _id: { $regex: `^${month}:` } })).toBe(0)
	})

	afterAll(async () => {
		await session?.endSession()
		await connection?.close()
	})

	it('reads all checkout sources from the active transaction and rolls them back', async () => {
		const mo = `TEST-${randomUUID()}`
		session.startTransaction()
		try {
			await connection
				.collection('manufacturing_orders')
				.insertOne({ mo_no: mo, order_qty: 10, size_ledger: { '8': { shipped_out_qty: 2 } } }, { session })
			await connection
				.collection('daily_mo_inventory_ledger')
				.insertOne({ mo_no: mo, date: '9876-02-01', size_ledger: { '8': { stocked_in_qty: 3 } } }, { session })
			await connection.collection('daily_po_shipping_progress').insertMany(
				[
					{ date: '9876-01-01', shipping_progress: { [mo]: { '8': 1 } } },
					{ date: '9876-02-01', shipping_progress: { [mo]: { '8': 2 } } }
				],
				{ session }
			)
			const result = await repository.getCheckoutSources('9876-01', '9876-02', [mo])
			expect(result.orders).toEqual([expect.objectContaining({ mo_no: mo, order_qty: 10 })])
			expect(result.dailyStock).toEqual([expect.objectContaining({ mo_no: mo })])
			expect(result.previousShipping).toEqual(
				expect.arrayContaining([expect.objectContaining({ shipping_progress: { [mo]: { '8': 1 } } })])
			)
			expect(result.currentShipping).toEqual(
				expect.arrayContaining([expect.objectContaining({ shipping_progress: { [mo]: { '8': 2 } } })])
			)
			expect(modelSessions.get('orders') === session).toBe(true)
			expect(modelSessions.get('dailyStock') === session).toBe(true)
			expect(modelSessions.get('shipping') === session).toBe(true)
			expect(await connection.collection('manufacturing_orders').findOne({ mo_no: mo })).toBeNull()
		} finally {
			await session.abortTransaction()
		}
		expect(await connection.collection('manufacturing_orders').findOne({ mo_no: mo })).toBeNull()
	})

	it('reads uncommitted control state and snapshots through their models', async () => {
		const controls = connection.collection<{ _id: string; rollback_month: string }>('inventory_audit_control')
		const snapshots = connection.collection('inventory_audit_rollback_snapshot')
		const marker = `TEST-${randomUUID()}`
		if (await controls.findOne({ _id: 'checkout' }))
			throw new Error('Existing checkout control; refusing to alter it')
		session.startTransaction()
		try {
			await controls.insertOne({ _id: 'checkout', rollback_month: marker }, { session })
			await snapshots.insertOne(
				{ mo_no: marker, year_month: '9876-02', rollback_month: marker, size_ledger: {} },
				{ session }
			)
			expect(await repository.getClosureState()).toEqual(expect.objectContaining({ rollback_month: marker }))
			expect(await repository.getRollbackSnapshots(marker)).toEqual([
				expect.objectContaining({ mo_no: marker, rollback_month: marker })
			])
			expect(modelSessions.get('control') === session).toBe(true)
			expect(modelSessions.get('snapshot') === session).toBe(true)
			expect(await controls.findOne({ _id: 'checkout' })).toBeNull()
		} finally {
			await session.abortTransaction()
		}
		expect(await snapshots.findOne({ mo_no: marker })).toBeNull()
	})

	it('reads uncommitted audit records through the model without changing their raw fields', async () => {
		const audits = connection.collection('mo_inventory_audit')
		const month = `TEST-${randomUUID()}`
		session.startTransaction()
		try {
			await audits.insertOne(
				{
					mo_no: month,
					year_month: month,
					inventory_closure_status: 'pending',
					size_ledger: { '8': { beginning_inventory_qty: 5 } },
					extra_field: 'preserved'
				},
				{ session }
			)
			expect(await repository.getClosureRecords(month)).toEqual([
				expect.objectContaining({
					mo_no: month,
					extra_field: 'preserved',
					size_ledger: { '8': { beginning_inventory_qty: 5 } }
				})
			])
			expect(modelSessions.get('audit') === session).toBe(true)
			expect(await audits.findOne({ mo_no: month })).toBeNull()
		} finally {
			await session.abortTransaction()
		}
		expect(await audits.findOne({ mo_no: month })).toBeNull()
	})

	it('rolls back snapshot, control and audit changes together', async () => {
		const month = `TEST-${randomUUID()}`
		const current = `TEST-${randomUUID()}`
		const controls = connection.collection<{ _id: string }>('inventory_audit_control')
		const snapshots = connection.collection('inventory_audit_rollback_snapshot')
		const audits = connection.collection('mo_inventory_audit')
		if (await controls.findOne({ _id: 'checkout' }))
			throw new Error('Existing checkout control; refusing to alter it')
		session.startTransaction()
		try {
			const record = {
				mo_no: month,
				year_month: current,
				inventory_closure_status: 'pending' as const,
				size_ledger: {},
				extra_field: 'preserved'
			}
			await controls.insertOne({ _id: 'checkout' }, { session })
			await audits.insertOne({ ...record }, { session })
			await repository.persistRollback(month, current, [record])
			expect(await snapshots.findOne({ mo_no: month }, { session })).toEqual(
				expect.objectContaining({ rollback_month: month, extra_field: 'preserved', size_ledger: {} })
			)
			expect(await audits.findOne({ mo_no: month }, { session })).toBeNull()
			expect(await snapshots.findOne({ mo_no: month })).toBeNull()
		} finally {
			await session.abortTransaction()
		}
		expect(await snapshots.findOne({ mo_no: month })).toBeNull()
		expect(await controls.findOne({ _id: 'checkout' })).toBeNull()
	})

	it('preserves audit timestamps and fields when checkout is aborted', async () => {
		const month = `TEST-${randomUUID()}`
		const nextMonth = `TEST-${randomUUID()}`
		const audits = connection.collection('mo_inventory_audit')
		const updatedAt = new Date('2020-01-01T00:00:00.000Z')
		const ledger = {
			'8': {
				order_qty: 10,
				beginning_inventory_qty: 1,
				stocked_in_qty: 2,
				shipped_out_qty: 1,
				supplemental_stocked_in_qty: 0,
				supplemental_shipped_out_qty: 0,
				extra_field: 7
			}
		}
		session.startTransaction()
		try {
			await audits.insertOne(
				{
					mo_no: month,
					year_month: month,
					inventory_closure_status: 'pending',
					size_ledger: ledger,
					updated_at: updatedAt
				},
				{ session }
			)
			await repository.persistCheckout(
				month,
				nextMonth,
				[
					{
						mo_no: month,
						year_month: nextMonth,
						inventory_closure_status: 'pending',
						size_ledger: ledger,
						extra_field: 'preserved'
					}
				],
				false
			)
			expect(await audits.findOne({ mo_no: month, year_month: month }, { session })).toEqual(
				expect.objectContaining({ inventory_closure_status: 'completed', updated_at: updatedAt })
			)
			expect(await audits.findOne({ mo_no: month, year_month: nextMonth }, { session })).toEqual(
				expect.objectContaining({ extra_field: 'preserved', size_ledger: ledger })
			)
			expect(await audits.findOne({ mo_no: month })).toBeNull()
		} finally {
			await session.abortTransaction()
		}
		expect(await audits.findOne({ mo_no: month })).toBeNull()
	})

	it('commits checkout records atomically', async () => {
		const marker = `TEST-${randomUUID()}`
		const nextMonth = `TEST-${randomUUID()}`
		const audits = connection.collection('mo_inventory_audit')
		session.startTransaction()
		try {
			await audits.insertOne(
				{
					mo_no: marker,
					year_month: marker,
					inventory_closure_status: 'pending',
					size_ledger: {},
					test_marker: marker
				},
				{ session }
			)
			await repository.persistCheckout(
				marker,
				nextMonth,
				[
					{
						mo_no: marker,
						year_month: nextMonth,
						inventory_closure_status: 'pending',
						size_ledger: {},
						test_marker: marker
					}
				],
				false
			)
			expect(await audits.countDocuments({ test_marker: marker })).toBe(0)
			await session.commitTransaction()
			const records = await audits.find({ test_marker: marker }).toArray()
			expect(records).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ year_month: marker, inventory_closure_status: 'completed' }),
					expect.objectContaining({ year_month: nextMonth, inventory_closure_status: 'pending' })
				])
			)
			expect(records).toHaveLength(2)
		} finally {
			if (session.inTransaction()) await session.abortTransaction()
			await audits.deleteMany({ mo_no: marker, test_marker: marker })
		}
		expect(await audits.countDocuments({ mo_no: marker, test_marker: marker })).toBe(0)
	})

	it('acquires a previously absent lock', async () => {
		const locks = connection.collection<TestLock>('inventory_audit_operation_lock')
		const marker = randomUUID()
		if (await locks.findOne({ _id: 'checkout' })) throw new Error('Existing checkout lock; refusing to alter it')
		let marked = false
		try {
			await repository.withClosureLock(async (owner) => {
				const result = await locks.updateOne({ _id: 'checkout', owner }, { $set: { test_marker: marker } })
				expect(result.matchedCount).toBe(1)
				marked = true
			})
		} finally {
			if (marked) await removeTestLock(locks, marker)
		}
	})

	it('excludes a second owner and fences within the transaction', async () => {
		const locks = connection.collection<TestLock>('inventory_audit_operation_lock')
		const marker = randomUUID()
		if (await locks.findOne({ _id: 'checkout' })) throw new Error('Existing checkout lock; refusing to alter it')
		await locks.insertOne({ _id: 'checkout', test_marker: marker })
		try {
			await repository.withClosureLock(async (owner) => {
				await expect(repository.withClosureLock(async () => undefined)).rejects.toBeInstanceOf(
					DuplicatedCheckoutProcessException
				)
				session.startTransaction()
				try {
					await repository.fenceClosureLock(owner)
					expect((await locks.findOne({ _id: 'checkout' }, { session }))?.fenced_at).toBeInstanceOf(Date)
					expect((await locks.findOne({ _id: 'checkout' }))?.fenced_at).toBeUndefined()
					expect(lockSessions.some((value) => value === session)).toBe(true)
				} finally {
					await session.abortTransaction()
				}
			})
			expect((await locks.findOne({ _id: 'checkout', test_marker: marker }))?.owner).toBeUndefined()
		} finally {
			await removeTestLock(locks, marker)
		}
	})

	it('rejects fencing an expired owner', async () => {
		const locks = connection.collection<TestLock>('inventory_audit_operation_lock')
		const marker = randomUUID()
		if (await locks.findOne({ _id: 'checkout' })) throw new Error('Existing checkout lock; refusing to alter it')
		await locks.insertOne({ _id: 'checkout', test_marker: marker })
		try {
			await repository.withClosureLock(async (owner) => {
				const result = await locks.updateOne(
					{ _id: 'checkout', test_marker: marker, owner },
					{ $set: { expires_at: new Date(0) } }
				)
				expect(result.matchedCount).toBe(1)
				session.startTransaction()
				try {
					await expect(repository.fenceClosureLock(owner)).rejects.toBeInstanceOf(ClosureLockExpiredException)
				} finally {
					await session.abortTransaction()
				}
			})
		} finally {
			await removeTestLock(locks, marker)
		}
	})
})
