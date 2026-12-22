import { TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { format } from 'date-fns'
import mongoose from 'mongoose'
import { randomUUID } from 'node:crypto'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { UpsertEpcsMatchCommand } from '@modules/finished-goods/application/commands/upsert-epcs-match/upsert-epcs-match.command'
import { UpsertEpcsMatchHandler } from '@modules/finished-goods/application/commands/upsert-epcs-match/upsert-epcs-match.handler'
import { ManufacturingOrderCapacityExceededError } from '@modules/finished-goods/application/exceptions/manufacturing-order-capacity-exceeded.exception'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { UpsertEpcsMatchData } from '@modules/finished-goods/domain/types'
import {
	FinishedGoodsEpcMatch,
	FinishedGoodsEpcMatchSchema
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/epc-match.schema'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcSchema
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import {
	MoInventoryAudit,
	MoInventoryAuditSchema
} from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema'
import {
	InventoryAuditWriteGuard,
	InventoryAuditWriteGuardSchema
} from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-closure.schema'
import { ManufacturingOrder, ManufacturingOrderSchema } from '@modules/order/schemas/manufacturing-order.schema'
import { assertIsolatedRuntime } from '../../../../../../../../test/finished-goods/support/isolated-runtime'
import { FinishedGoodsEpcRepository } from '../finished-goods-epc.repository'
import { ManufacturingOrderExchangeLedgerRepository } from '../manufacturing-order-exchange-ledger.repository'

const uri = 'mongodb://127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019/?replicaSet=fg_test'
const dbName = `finished_goods_exchange_${randomUUID().replaceAll('-', '')}_test`
const currentMonth = format(new Date(), 'yyyy-MM')

const integration = process.env.RUN_ISOLATED_INTEGRATION_TESTS === '1' ? describe : describe.skip

integration('FinishedGoodsEpcRepository exchange MO ledger integration', () => {
	let connection: mongoose.Connection
	let epcModel: mongoose.Model<FinishedGoodsEpc>
	let epcMatchModel: mongoose.Model<FinishedGoodsEpcMatch>
	let manufacturingOrderModel: mongoose.Model<ManufacturingOrder>
	let inventoryAuditModel: mongoose.Model<MoInventoryAudit>
	let repository: FinishedGoodsEpcRepository
	let txHost: TransactionHost<TransactionalAdapterMongoose>
	const fixtureMos: string[] = []
	const fixtureEpcs: string[] = []

	beforeAll(async () => {
		assertIsolatedRuntime()
		connection = await mongoose
			.createConnection(uri, { dbName, autoIndex: false, serverSelectionTimeoutMS: 5000 })
			.asPromise()

		connection.model('Department', new mongoose.Schema({ code: String, name: mongoose.Schema.Types.Mixed }))
		connection.model('StorageLocation', new mongoose.Schema({ name: String }))
		epcModel = connection.model(FinishedGoodsEpc.name, FinishedGoodsEpcSchema)
		epcMatchModel = connection.model(FinishedGoodsEpcMatch.name, FinishedGoodsEpcMatchSchema)
		manufacturingOrderModel = connection.model(ManufacturingOrder.name, ManufacturingOrderSchema)
		inventoryAuditModel = connection.model(MoInventoryAudit.name, MoInventoryAuditSchema)

		const adapter = new TransactionalAdapterMongoose({ mongooseConnectionToken: DATA_WAREHOUSE_CONNECTION })
		txHost = new TransactionHost({
			connectionName: DATA_WAREHOUSE_CONNECTION,
			...adapter.optionsFactory(connection)
		} as never)
		repository = new FinishedGoodsEpcRepository(
			txHost,
			epcModel,
			epcMatchModel,
			{} as never,
			new ManufacturingOrderExchangeLedgerRepository(
				manufacturingOrderModel,
				inventoryAuditModel,
				connection.model(InventoryAuditWriteGuard.name, InventoryAuditWriteGuardSchema)
			)
		)
	}, 30000)

	afterAll(async () => {
		if (!connection) return
		await Promise.all([
			epcModel.deleteMany({ epc: { $in: fixtureEpcs } }),
			epcMatchModel.deleteMany({ epc: { $in: fixtureEpcs } }),
			manufacturingOrderModel.deleteMany({ mo_no: { $in: fixtureMos } }),
			inventoryAuditModel.deleteMany({ mo_no: { $in: fixtureMos } })
		])
		await connection.close()
	})

	it('reports scanning EPCs previously in stock and shipped as ledger increments by size', async () => {
		const source = moId()
		const epcs = [epcId(), epcId(), epcId(), epcId(), epcId(), epcId()]
		fixtureMos.push(source)
		fixtureEpcs.push(...epcs)
		await Promise.all([
			createEpc(epcs[0], source, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(epcs[1], source, '9', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(epcs[2], source, '8', FinishedGoodsEpcStatus.IN_STOCK, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(epcs[3], source, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.SCANNING),
			createEpc(epcs[4], source, '9', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.SHIPPED),
			createEpc(epcs[5], source, '9', FinishedGoodsEpcStatus.IN_STOCK, FinishedGoodsEpcStatus.SHIPPED)
		])

		const [result] = await repository.getPendingExchangeMos('exchange-test', [source])
		expect(result.epcs).toHaveLength(6)
		expect(result.stocked_in_sizes).toEqual(
			expect.arrayContaining([
				{ size_numcode: '8', qty: 1 },
				{ size_numcode: '9', qty: 1 }
			])
		)
		expect(result.stocked_in_sizes).toHaveLength(2)
		expect(result).toHaveProperty('shipped_out_sizes', [{ size_numcode: '9', qty: 1 }])
	}, 30000)

	it('adjusts source and target size ledgers once and creates missing current-month audits', async () => {
		const sourceA = moId()
		const targetA = moId()
		const sourceB = moId()
		const targetB = moId()
		const eligibleSize8A = epcId()
		const eligibleSize8B = epcId()
		const eligibleSize9 = epcId()
		const ignoredInStock = epcId()
		const ignoredScanning = epcId()
		const eligibleSourceB = epcId()
		fixtureMos.push(sourceA, targetA, sourceB, targetB)
		fixtureEpcs.push(eligibleSize8A, eligibleSize8B, eligibleSize9, ignoredInStock, ignoredScanning, eligibleSourceB)

		await Promise.all([
			createMo(sourceA, { '8': 10, '9': 5 }),
			createMo(targetA, { '8': 3, '9': 2 }),
			createMo(sourceB, { '8': 3 }),
			createMo(targetB, { '8': 4 })
		])
		await createAudit(sourceA, { '8': 7, '9': 2 })
		await createAudit(targetB, { '8': 6 })

		await Promise.all([
			createEpc(eligibleSize8A, sourceA, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(eligibleSize8B, sourceA, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(eligibleSize9, sourceA, '9', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(ignoredInStock, sourceA, '8', FinishedGoodsEpcStatus.IN_STOCK, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(ignoredScanning, sourceA, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.SCANNING),
			createEpc(eligibleSourceB, sourceB, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])

		const exchange = async (epcs: string[], targetMo: string) =>
			txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
				repository.exchangeManufacturingOrder(epcs, targetMo)
			)

		await exchange([eligibleSize8A, eligibleSize8B, eligibleSize9, ignoredInStock, ignoredScanning], targetA)
		await exchange([eligibleSourceB], targetB)

		expect((await readStockedIn(sourceA, '8')).qty).toBe(8)
		expect((await readStockedIn(targetA, '8')).qty).toBe(5)
		expect((await readStockedIn(sourceA, '9')).qty).toBe(4)
		expect((await readStockedIn(targetA, '9')).qty).toBe(3)
		expect((await readStockedIn(sourceB, '8')).qty).toBe(2)
		expect((await readStockedIn(targetB, '8')).qty).toBe(5)

		expect((await readAuditStockedIn(sourceA, '8')).qty).toBe(5)
		expect((await readAuditStockedIn(targetA, '8')).qty).toBe(2)
		expect((await readAuditStockedIn(sourceA, '9')).qty).toBe(1)
		expect((await readAuditStockedIn(targetA, '9')).qty).toBe(1)
		expect((await readAuditStockedIn(sourceB, '8')).qty).toBe(-1)
		expect((await readAuditStockedIn(targetB, '8')).qty).toBe(7)
		expect(await inventoryAuditModel.countDocuments({ mo_no: targetA, year_month: currentMonth })).toBe(1)
		expect(await inventoryAuditModel.countDocuments({ mo_no: sourceB, year_month: currentMonth })).toBe(1)

		await exchange([eligibleSize8A, eligibleSize8B, eligibleSize9, ignoredInStock, ignoredScanning], targetA)
		await exchange([eligibleSourceB], targetB)

		expect((await readStockedIn(sourceA, '8')).qty).toBe(8)
		expect((await readStockedIn(targetA, '8')).qty).toBe(5)
		expect((await readAuditStockedIn(sourceA, '8')).qty).toBe(5)
		expect((await readAuditStockedIn(targetA, '8')).qty).toBe(2)
	}, 30000)

	it('groups multiple source orders for one target and leaves older audits unchanged', async () => {
		const sourceA = moId()
		const sourceB = moId()
		const target = moId()
		const epcA = epcId()
		const epcB = epcId()
		fixtureMos.push(sourceA, sourceB, target)
		fixtureEpcs.push(epcA, epcB)
		await Promise.all([
			createMo(sourceA, { '8': 4 }),
			createMo(sourceB, { '8': 3 }),
			createMo(target, { '8': 1 }),
			createEpc(epcA, sourceA, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(epcB, sourceB, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])
		await inventoryAuditModel.create({
			mo_no: sourceA,
			year_month: '2000-01',
			inventory_closure_status: 'completed',
			size_ledger: {
				'8': {
					order_qty: 14,
					beginning_inventory_qty: 0,
					stocked_in_qty: 5,
					shipped_out_qty: 0,
					supplemental_stocked_in_qty: 0,
					supplemental_shipped_out_qty: 0
				}
			}
		})

		await txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
			repository.exchangeManufacturingOrder([epcA, epcB], target)
		)
		expect((await readStockedIn(sourceA, '8')).qty).toBe(3)
		expect((await readStockedIn(sourceB, '8')).qty).toBe(2)
		expect((await readStockedIn(target, '8')).qty).toBe(3)
		expect((await readAuditStockedIn(target, '8')).qty).toBe(2)
		const oldAudit = await inventoryAuditModel.findOne({ mo_no: sourceA, year_month: '2000-01' }).lean()
		expect(oldAudit.size_ledger['8'].stocked_in_qty).toBe(5)
	}, 30000)

	it('does not change ledgers when no EPC meets both status conditions', async () => {
		const source = moId()
		const target = moId()
		const epc = epcId()
		fixtureMos.push(source, target)
		fixtureEpcs.push(epc)
		await Promise.all([
			createMo(source, { '8': 4 }),
			createMo(target, { '8': 1 }),
			createEpc(epc, source, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.SCANNING)
		])
		await txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
			repository.exchangeManufacturingOrder([epc], target)
		)
		expect((await readStockedIn(source, '8')).qty).toBe(4)
		expect((await readStockedIn(target, '8')).qty).toBe(1)
		expect(await inventoryAuditModel.countDocuments({ mo_no: { $in: [source, target] } })).toBe(0)
	}, 30000)

	it('rolls back the exchange when the target order lacks the EPC size', async () => {
		const source = moId()
		const target = moId()
		const epc = epcId()
		fixtureMos.push(source, target)
		fixtureEpcs.push(epc)
		await Promise.all([
			createMo(source, { '8': 4 }),
			createMo(target, { '9': 1 }),
			createEpc(epc, source, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])
		await expect(
			txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
				repository.exchangeManufacturingOrder([epc], target)
			)
		).rejects.toThrow()
		expect((await readStockedIn(source, '8')).qty).toBe(4)
		expect((await epcModel.findOne({ epc }).lean()).mo_no).toBe(source)
		expect((await epcMatchModel.findOne({ epc }).lean()).mo_no).toBe(source)
		expect(await inventoryAuditModel.countDocuments({ mo_no: { $in: [source, target] } })).toBe(0)
	}, 30000)

	it('rejects exceeding any target size and rolls back all ledger and EPC changes', async () => {
		const source = moId()
		const target = moId()
		const epcs = [epcId(), epcId()]
		fixtureMos.push(source, target)
		fixtureEpcs.push(...epcs)
		await Promise.all([
			createMo(source, { '8': 4, '9': 4 }),
			createMo(target, { '8': 1, '9': 2 }),
			createEpc(epcs[0], source, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(epcs[1], source, '9', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])
		await manufacturingOrderModel.updateOne({ mo_no: target }, { $set: { 'size_ledger.9.order_qty': 2 } })
		await Promise.all([createAudit(source, { '8': 3, '9': 4 }), createAudit(target, { '8': 1, '9': 2 })])

		await expect(
			txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
				repository.exchangeManufacturingOrder(epcs, target)
			)
		).rejects.toBeInstanceOf(ManufacturingOrderCapacityExceededError)
		expect((await readStockedIn(source, '8')).qty).toBe(4)
		expect((await readStockedIn(source, '9')).qty).toBe(4)
		expect((await readStockedIn(target, '8')).qty).toBe(1)
		expect((await readStockedIn(target, '9')).qty).toBe(2)
		expect((await readAuditStockedIn(source, '8')).qty).toBe(3)
		expect((await readAuditStockedIn(target, '9')).qty).toBe(2)
		expect(await epcModel.countDocuments({ epc: { $in: epcs }, mo_no: source })).toBe(2)
		expect(await epcMatchModel.countDocuments({ epc: { $in: epcs }, mo_no: source })).toBe(2)
	}, 30000)

	it('allows exactly the limit after applying recall and return quantities', async () => {
		const source = moId()
		const target = moId()
		const epc = epcId()
		fixtureMos.push(source, target)
		fixtureEpcs.push(epc)
		await Promise.all([
			createMo(source, { '8': 3 }),
			createMo(target, { '8': 10 }),
			createEpc(epc, source, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])
		await manufacturingOrderModel.updateOne(
			{ mo_no: target },
			{
				$set: {
					'size_ledger.8.order_qty': 10,
					'size_ledger.8.total_recall_tx': 2,
					'size_ledger.8.total_return_tx': 1
				}
			}
		)
		await txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
			repository.exchangeManufacturingOrder([epc], target)
		)
		expect((await readStockedIn(target, '8')).qty).toBe(11)
		expect((await readStockedIn(source, '8')).qty).toBe(2)
	}, 30000)

	it('BR-05: transfers shipped and inbound quantities between MOs and monthly audits', async () => {
		const source = moId()
		const target = moId()
		const epc = epcId()
		fixtureMos.push(source, target)
		fixtureEpcs.push(epc)
		await Promise.all([
			createMo(source, { '8': 4 }),
			createMo(target, { '8': 3 }),
			createEpc(epc, source, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.SHIPPED)
		])
		await Promise.all([
			manufacturingOrderModel.updateOne({ mo_no: source }, { $set: { 'size_ledger.8.shipped_out_qty': 2 } }),
			manufacturingOrderModel.updateOne(
				{ mo_no: target },
				{ $set: { 'size_ledger.8.shipped_out_qty': 1, 'size_ledger.8.order_qty': 4 } }
			),
			createAudit(source, { '8': 4 }),
			createAudit(target, { '8': 3 })
		])
		await Promise.all([
			inventoryAuditModel.updateOne(
				{ mo_no: source, year_month: currentMonth },
				{ $set: { 'size_ledger.8.shipped_out_qty': 2 } }
			),
			inventoryAuditModel.updateOne(
				{ mo_no: target, year_month: currentMonth },
				{ $set: { 'size_ledger.8.shipped_out_qty': 1 } }
			)
		])

		await txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
			repository.exchangeManufacturingOrder([epc], target)
		)

		const [sourceOrder, targetOrder, sourceAudit, targetAudit] = await Promise.all([
			manufacturingOrderModel.findOne({ mo_no: source }).lean(),
			manufacturingOrderModel.findOne({ mo_no: target }).lean(),
			inventoryAuditModel.findOne({ mo_no: source, year_month: currentMonth }).lean(),
			inventoryAuditModel.findOne({ mo_no: target, year_month: currentMonth }).lean()
		])
		expect(sourceOrder.size_ledger['8']).toMatchObject({ stocked_in_qty: 3, shipped_out_qty: 1 })
		expect(targetOrder.size_ledger['8']).toMatchObject({ stocked_in_qty: 4, shipped_out_qty: 2 })
		expect(sourceAudit.size_ledger['8']).toMatchObject({ stocked_in_qty: 3, shipped_out_qty: 1 })
		expect(targetAudit.size_ledger['8']).toMatchObject({ stocked_in_qty: 4, shipped_out_qty: 2 })
		expect((await epcModel.findOne({ epc }).lean()).mo_no).toBe(target)
		expect((await epcMatchModel.findOne({ epc }).lean()).mo_no).toBe(target)
	}, 30000)

	it('BR-05: aggregates shipped quantity from multiple source MOs before checking target capacity', async () => {
		const sources = [moId(), moId()]
		const target = moId()
		const epcs = [epcId(), epcId()]
		fixtureMos.push(...sources, target)
		fixtureEpcs.push(...epcs)
		await Promise.all([
			createMo(sources[0], { '8': 2 }),
			createMo(sources[1], { '8': 2 }),
			createMo(target, { '8': 2 }),
			...sources.map((source, index) =>
				createEpc(epcs[index], source, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.SHIPPED)
			)
		])
		await Promise.all(
			sources.map((source) =>
				manufacturingOrderModel.updateOne({ mo_no: source }, { $set: { 'size_ledger.8.shipped_out_qty': 1 } })
			)
		)
		await manufacturingOrderModel.updateOne({ mo_no: target }, { $set: { 'size_ledger.8.order_qty': 4 } })
		await createAudit(target, { '8': 2 })

		await txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
			repository.exchangeManufacturingOrder(epcs, target)
		)

		const [sourceOrders, targetOrder] = await Promise.all([
			manufacturingOrderModel
				.find({ mo_no: { $in: sources } })
				.sort({ mo_no: 1 })
				.lean(),
			manufacturingOrderModel.findOne({ mo_no: target }).lean()
		])
		expect(sourceOrders.map((order) => order.size_ledger['8'])).toEqual([
			expect.objectContaining({ stocked_in_qty: 1, shipped_out_qty: 0 }),
			expect.objectContaining({ stocked_in_qty: 1, shipped_out_qty: 0 })
		])
		expect(targetOrder.size_ledger['8']).toMatchObject({ stocked_in_qty: 4, shipped_out_qty: 2 })
		expect((await readAuditStockedIn(target, '8')).qty).toBe(4)
		expect(
			(await inventoryAuditModel.findOne({ mo_no: target, year_month: currentMonth }).lean()).size_ledger['8']
		).toMatchObject({ shipped_out_qty: 2 })
	}, 30000)

	it('BR-05: rejects an over-limit shipped transfer without partial writes', async () => {
		const source = moId()
		const target = moId()
		const epc = epcId()
		fixtureMos.push(source, target)
		fixtureEpcs.push(epc)
		await Promise.all([
			createMo(source, { '8': 2 }),
			createMo(target, { '8': 4 }),
			createEpc(epc, source, '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.SHIPPED)
		])
		await Promise.all([
			manufacturingOrderModel.updateOne({ mo_no: source }, { $set: { 'size_ledger.8.shipped_out_qty': 1 } }),
			manufacturingOrderModel.updateOne(
				{ mo_no: target },
				{ $set: { 'size_ledger.8.shipped_out_qty': 1, 'size_ledger.8.order_qty': 4 } }
			),
			createAudit(source, { '8': 2 }),
			createAudit(target, { '8': 4 })
		])
		await inventoryAuditModel.updateOne(
			{ mo_no: source, year_month: currentMonth },
			{ $set: { 'size_ledger.8.shipped_out_qty': 1 } }
		)
		await inventoryAuditModel.updateOne(
			{ mo_no: target, year_month: currentMonth },
			{ $set: { 'size_ledger.8.shipped_out_qty': 1 } }
		)

		await expect(
			txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
				repository.exchangeManufacturingOrder([epc], target)
			)
		).rejects.toBeInstanceOf(ManufacturingOrderCapacityExceededError)
		expect(await manufacturingOrderModel.findOne({ mo_no: source }).lean()).toMatchObject({
			size_ledger: { '8': { stocked_in_qty: 2, shipped_out_qty: 1 } }
		})
		expect(await manufacturingOrderModel.findOne({ mo_no: target }).lean()).toMatchObject({
			size_ledger: { '8': { stocked_in_qty: 4, shipped_out_qty: 1 } }
		})
		expect(await inventoryAuditModel.findOne({ mo_no: source, year_month: currentMonth }).lean()).toMatchObject({
			size_ledger: { '8': { stocked_in_qty: 2, shipped_out_qty: 1 } }
		})
		expect(await inventoryAuditModel.findOne({ mo_no: target, year_month: currentMonth }).lean()).toMatchObject({
			size_ledger: { '8': { stocked_in_qty: 4, shipped_out_qty: 1 } }
		})
		expect((await epcModel.findOne({ epc }).lean()).mo_no).toBe(source)
		expect((await epcMatchModel.findOne({ epc }).lean()).mo_no).toBe(source)
	}, 30000)

	it('allows only one concurrent exchange for the last available target unit', async () => {
		const sources = [moId(), moId()]
		const target = moId()
		const epcs = [epcId(), epcId()]
		fixtureMos.push(...sources, target)
		fixtureEpcs.push(...epcs)
		await Promise.all([
			createMo(sources[0], { '8': 2 }),
			createMo(sources[1], { '8': 2 }),
			createMo(target, { '8': 4 }),
			createEpc(epcs[0], sources[0], '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(epcs[1], sources[1], '8', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])
		await manufacturingOrderModel.updateOne({ mo_no: target }, { $set: { 'size_ledger.8.order_qty': 5 } })
		const results = await Promise.allSettled(
			epcs.map((epc) =>
				txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
					repository.exchangeManufacturingOrder([epc], target)
				)
			)
		)
		expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
		const rejected = results.find((result) => result.status === 'rejected')
		expect(rejected).toMatchObject({
			status: 'rejected',
			reason: expect.any(ManufacturingOrderCapacityExceededError)
		})
		expect((await readStockedIn(target, '8')).qty).toBe(5)
		expect((await readAuditStockedIn(target, '8')).qty).toBe(1)
		expect(await epcModel.countDocuments({ epc: { $in: epcs }, mo_no: target })).toBe(1)
		expect(await epcMatchModel.countDocuments({ epc: { $in: epcs }, mo_no: target })).toBe(1)
	}, 30000)

	it('reconciles an upserted EPC and its monthly audits exactly once', async () => {
		const source = moId()
		const target = moId()
		const epc = epcId()
		fixtureMos.push(source, target)
		fixtureEpcs.push(epc)
		await Promise.all([
			createMo(source, { '07': 1 }),
			createMo(target, { '07': 0 }),
			createEpc(epc, source, '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])
		await createAudit(source, { '07': 1 })
		const data = upsertData(epc, target, '07')
		await upsert(data)
		expect((await readStockedIn(source, '07')).qty).toBe(0)
		expect((await readStockedIn(target, '07')).qty).toBe(1)
		expect((await readAuditStockedIn(source, '07')).qty).toBe(0)
		expect((await readAuditStockedIn(target, '07')).qty).toBe(1)
		expect((await epcModel.findOne({ epc }).lean()).mo_no).toBe(target)
		expect((await epcMatchModel.findOne({ epc }).lean()).mo_no).toBe(target)
		await upsert(data)
		expect((await readStockedIn(target, '07')).qty).toBe(1)
		expect((await readAuditStockedIn(target, '07')).qty).toBe(1)
	}, 30000)

	it('creates a missing match when assigning an MO to a scanning EPC', async () => {
		const source = moId()
		const target = moId()
		const epc = epcId()
		fixtureMos.push(source, target)
		fixtureEpcs.push(epc)
		await createEpc(epc, source, '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.SCANNING)
		await epcMatchModel.deleteOne({ epc })

		await upsert(upsertData(epc, target, '07'))

		expect((await epcModel.findOne({ epc }).lean()).mo_no).toBe(target)
		expect(await epcMatchModel.findOne({ epc }).lean()).toMatchObject({ epc, mo_no: target })
	}, 30000)

	it('updates both collections through the upsert command for existing and missing matches', async () => {
		const source = moId()
		const target = moId()
		const epcs = [epcId(), epcId()]
		fixtureMos.push(source, target)
		fixtureEpcs.push(...epcs)
		await Promise.all(
			epcs.map((epc) =>
				createEpc(epc, source, '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.SCANNING)
			)
		)
		await epcMatchModel.deleteOne({ epc: epcs[1] })
		const targetMo = {
			mo_no: target,
			factory_shoes_style: 'exchange-test',
			cust_shoes_style: 'exchange-test',
			color_sn: 'exchange-test',
			factory_code_produce: 'exchange-test',
			brand_name: 'exchange-test',
			mat_code: 'exchange-test',
			sizes: [{ size_numcode: '07', size_qty: 2 }]
		}
		const handler = new UpsertEpcsMatchHandler(
			repository,
			{ mergeObjectContext: () => undefined } as never,
			{ getOneRawManufacturingOrder: async () => targetMo } as never
		)

		await txHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
			handler.execute(
				new UpsertEpcsMatchCommand('exchange-test', source, target, FinishedGoodsEpcStatus.SCANNING, '07', 2)
			)
		)

		expect(await epcModel.countDocuments({ epc: { $in: epcs }, mo_no: target })).toBe(2)
		expect(await epcMatchModel.countDocuments({ epc: { $in: epcs }, mo_no: target })).toBe(2)
	}, 30000)

	it('selects only scanning EPCs for an MO exchange', async () => {
		const source = moId()
		const epcs = [epcId(), epcId()]
		fixtureMos.push(source)
		fixtureEpcs.push(...epcs)
		await Promise.all([
			createEpc(epcs[0], source, '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(epcs[1], source, '07', FinishedGoodsEpcStatus.IN_STOCK, FinishedGoodsEpcStatus.IN_STOCK)
		])

		const selected = await repository.getPendingExchangeEpcs({
			deviceSerialNumber: 'exchange-test',
			manufacturingOrder: source,
			previousStatus: FinishedGoodsEpcStatus.IN_STOCK,
			sizeNumber: '07',
			quantity: 10
		})
		expect(selected.map(({ epc }) => epc)).toEqual([epcs[0]])
	}, 30000)

	it('does not select every EPC when the requested quantity is zero', async () => {
		const source = moId()
		const epc = epcId()
		fixtureMos.push(source)
		fixtureEpcs.push(epc)
		await createEpc(epc, source, '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)

		expect(
			await repository.getPendingExchangeEpcs({
				deviceSerialNumber: 'exchange-test',
				manufacturingOrder: source,
				previousStatus: FinishedGoodsEpcStatus.IN_STOCK,
				sizeNumber: '07',
				quantity: 0
			})
		).toEqual([])
	}, 30000)

	it.each(['exchange', 'upsert'] as const)(
		'uses primary transaction reads for %s when the connection prefers secondaries',
		async (operation) => {
			const source = moId()
			const target = moId()
			const epc = epcId()
			fixtureMos.push(source, target)
			fixtureEpcs.push(epc)
			await Promise.all([
				createMo(source, { '07': 1 }),
				createMo(target, { '07': 0 }),
				createEpc(epc, source, '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
			])
			const secondaryConnection = await mongoose
				.createConnection(uri, {
					dbName,
					readPreference: 'secondaryPreferred',
					autoIndex: false,
					serverSelectionTimeoutMS: 5000
				})
				.asPromise()
			try {
				secondaryConnection.model('Department', new mongoose.Schema({ code: String }))
				secondaryConnection.model('StorageLocation', new mongoose.Schema({ name: String }))
				const adapter = new TransactionalAdapterMongoose({ mongooseConnectionToken: DATA_WAREHOUSE_CONNECTION })
				const secondaryTxHost = new TransactionHost({
					connectionName: DATA_WAREHOUSE_CONNECTION,
					...adapter.optionsFactory(secondaryConnection)
				} as never)
				const secondaryRepository = new FinishedGoodsEpcRepository(
					secondaryTxHost,
					secondaryConnection.model(FinishedGoodsEpc.name, FinishedGoodsEpcSchema),
					secondaryConnection.model(FinishedGoodsEpcMatch.name, FinishedGoodsEpcMatchSchema),
					{} as never,
					new ManufacturingOrderExchangeLedgerRepository(
						secondaryConnection.model(ManufacturingOrder.name, ManufacturingOrderSchema),
						secondaryConnection.model(MoInventoryAudit.name, MoInventoryAuditSchema),
						secondaryConnection.model(InventoryAuditWriteGuard.name, InventoryAuditWriteGuardSchema)
					)
				)
				await secondaryTxHost.withTransaction({ writeConcern: { w: 'majority' } }, () =>
					operation === 'exchange'
						? secondaryRepository.exchangeManufacturingOrder([epc], target)
						: secondaryRepository.upsertEpcsMatch(upsertData(epc, target, '07'))
				)
				expect((await readStockedIn(source, '07')).qty).toBe(0)
				expect((await readStockedIn(target, '07')).qty).toBe(1)
				expect((await readAuditStockedIn(source, '07')).qty).toBe(-1)
				expect((await readAuditStockedIn(target, '07')).qty).toBe(1)
				expect((await epcModel.findOne({ epc }).lean()).mo_no).toBe(target)
				expect((await epcMatchModel.findOne({ epc }).lean()).mo_no).toBe(target)
			} finally {
				await secondaryConnection.close()
			}
		},
		30000
	)

	it('reconciles an upsert that changes size within the same order', async () => {
		const mo = moId()
		const epc = epcId()
		fixtureMos.push(mo)
		fixtureEpcs.push(epc)
		await Promise.all([
			createMo(mo, { '07': 2, '08': 3 }),
			createEpc(epc, mo, '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])
		await upsert(upsertData(epc, mo, '08'))
		expect((await readStockedIn(mo, '07')).qty).toBe(1)
		expect((await readStockedIn(mo, '08')).qty).toBe(4)
		expect((await readAuditStockedIn(mo, '07')).qty).toBe(-1)
		expect((await readAuditStockedIn(mo, '08')).qty).toBe(1)
	}, 30000)

	it('rolls back upsert EPC and ledger changes when the target limit is exceeded', async () => {
		const source = moId()
		const target = moId()
		const epc = epcId()
		fixtureMos.push(source, target)
		fixtureEpcs.push(epc)
		await Promise.all([
			createMo(source, { '07': 1 }),
			createMo(target, { '07': 2 }),
			createEpc(epc, source, '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])
		await manufacturingOrderModel.updateOne({ mo_no: target }, { $set: { 'size_ledger.07.order_qty': 2 } })
		await expect(upsert(upsertData(epc, target, '07'))).rejects.toBeInstanceOf(
			ManufacturingOrderCapacityExceededError
		)
		expect((await readStockedIn(source, '07')).qty).toBe(1)
		expect((await readStockedIn(target, '07')).qty).toBe(2)
		expect((await epcModel.findOne({ epc }).lean()).mo_no).toBe(source)
		expect((await epcMatchModel.findOne({ epc }).lean()).mo_no).toBe(source)
		expect(await inventoryAuditModel.countDocuments({ mo_no: { $in: [source, target] } })).toBe(0)
	}, 30000)

	it('does not reconcile upserted EPCs unless both status conditions hold', async () => {
		const source = moId()
		const target = moId()
		const epcs = [epcId(), epcId()]
		fixtureMos.push(source, target)
		fixtureEpcs.push(...epcs)
		await Promise.all([
			createMo(source, { '07': 1 }),
			createMo(target, { '07': 0 }),
			createEpc(epcs[0], source, '07', FinishedGoodsEpcStatus.IN_STOCK, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(epcs[1], source, '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.SCANNING)
		])
		await upsert(epcs.flatMap((epc) => upsertData(epc, target, '07')))
		expect((await readStockedIn(source, '07')).qty).toBe(1)
		expect((await readStockedIn(target, '07')).qty).toBe(0)
		expect(await epcModel.countDocuments({ epc: { $in: epcs }, mo_no: target })).toBe(2)
		expect(await inventoryAuditModel.countDocuments({ mo_no: { $in: [source, target] } })).toBe(0)
	}, 30000)

	it('rolls back upsert if the destination size ledger is missing', async () => {
		const source = moId()
		const target = moId()
		const epc = epcId()
		fixtureMos.push(source, target)
		fixtureEpcs.push(epc)
		await Promise.all([
			createMo(source, { '07': 1 }),
			createMo(target, { '08': 0 }),
			createEpc(epc, source, '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])
		await expect(upsert(upsertData(epc, target, '07'))).rejects.toThrow('Missing or invalid size')
		expect((await readStockedIn(source, '07')).qty).toBe(1)
		expect((await epcModel.findOne({ epc }).lean()).mo_no).toBe(source)
		expect((await epcMatchModel.findOne({ epc }).lean()).mo_no).toBe(source)
		expect(await inventoryAuditModel.countDocuments({ mo_no: { $in: [source, target] } })).toBe(0)
	}, 30000)

	it('allows only one concurrent upsert for the last available target unit', async () => {
		const sources = [moId(), moId()]
		const target = moId()
		const epcs = [epcId(), epcId()]
		fixtureMos.push(...sources, target)
		fixtureEpcs.push(...epcs)
		await Promise.all([
			createMo(sources[0], { '07': 1 }),
			createMo(sources[1], { '07': 1 }),
			createMo(target, { '07': 2 }),
			createEpc(epcs[0], sources[0], '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK),
			createEpc(epcs[1], sources[1], '07', FinishedGoodsEpcStatus.SCANNING, FinishedGoodsEpcStatus.IN_STOCK)
		])
		await manufacturingOrderModel.updateOne({ mo_no: target }, { $set: { 'size_ledger.07.order_qty': 3 } })
		const results = await Promise.allSettled(epcs.map((epc) => upsert(upsertData(epc, target, '07'))))
		expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
		expect(results.find((result) => result.status === 'rejected')).toMatchObject({
			status: 'rejected',
			reason: expect.any(ManufacturingOrderCapacityExceededError)
		})
		expect((await readStockedIn(target, '07')).qty).toBe(3)
		expect((await readAuditStockedIn(target, '07')).qty).toBe(1)
		expect(await epcModel.countDocuments({ epc: { $in: epcs }, mo_no: target })).toBe(1)
	}, 30000)

	function upsertData(epc: string, moNo: string, size: string): UpsertEpcsMatchData {
		return [
			{
				epc,
				mo_no: moNo,
				size_numcode: size,
				brand_name: 'exchange-test',
				mat_code: 'exchange-test',
				mo_noseq: '001',
				or_no: '',
				or_cust_po: '',
				factory_shoes_style: 'exchange-test',
				cust_shoes_style: 'exchange-test',
				color_sn: 'exchange-test',
				size_code: '',
				size_sumqty: 1,
				factory_code_produce: 'exchange-test',
				size_qty: 1,
				sync_id: 'exchange-test',
				remark: ''
			}
		]
	}

	async function upsert(data: UpsertEpcsMatchData): Promise<void> {
		await txHost.withTransaction({ writeConcern: { w: 'majority' } }, () => repository.upsertEpcsMatch(data))
	}

	async function createMo(moNo: string, sizes: Record<string, number>): Promise<void> {
		await manufacturingOrderModel.create({
			mo_no: moNo,
			brand_name: 'exchange-test',
			factory_code_produce: 'exchange-test',
			factory_shoes_style: 'exchange-test',
			cust_shoes_style: 'exchange-test',
			color_sn: 'exchange-test',
			order_qty: Object.values(sizes).reduce((sum, qty) => sum + qty, 0) + 10,
			size_ledger: Object.fromEntries(
				Object.entries(sizes).map(([size, stockedInQty]) => [
					size,
					{
						order_qty: stockedInQty + 10,
						stocked_in_qty: stockedInQty,
						total_recall_tx: 0,
						total_return_tx: 0,
						shipped_out_qty: 0
					}
				])
			)
		})
	}

	async function createAudit(moNo: string, sizes: Record<string, number>): Promise<void> {
		await inventoryAuditModel.create({
			mo_no: moNo,
			year_month: currentMonth,
			inventory_closure_status: 'pending',
			storage_locations: [],
			size_ledger: Object.fromEntries(
				Object.entries(sizes).map(([size, stockedInQty]) => [
					size,
					{
						order_qty: stockedInQty + 10,
						beginning_inventory_qty: 0,
						stocked_in_qty: stockedInQty,
						shipped_out_qty: 0,
						supplemental_stocked_in_qty: 0,
						supplemental_shipped_out_qty: 0
					}
				])
			)
		})
	}

	async function createEpc(
		epc: string,
		moNo: string,
		size: string,
		status: FinishedGoodsEpcStatus,
		previousStatus: FinishedGoodsEpcStatus
	): Promise<void> {
		await Promise.all([
			epcModel.create({
				epc,
				scannable: true,
				mo_no: moNo,
				factory_code_produce: 'exchange-test',
				color_sn: 'exchange-test',
				factory_shoes_style: 'exchange-test',
				size_numcode: size,
				inbound_device_sn: 'exchange-test',
				inbound_times: 1,
				status,
				previous_status: previousStatus,
				deleted: false
			}),
			epcMatchModel.create({
				epc,
				mo_no: moNo,
				factory_shoes_style: 'exchange-test',
				cust_shoes_style: 'exchange-test',
				color_sn: 'exchange-test',
				size_numcode: size,
				factory_code_produce: 'exchange-test'
			})
		])
	}

	async function readStockedIn(moNo: string, size: string): Promise<{ qty: number }> {
		const order = await manufacturingOrderModel.findOne({ mo_no: moNo }).lean()
		return { qty: order.size_ledger[size].stocked_in_qty }
	}

	async function readAuditStockedIn(moNo: string, size: string): Promise<{ qty: number }> {
		const audit = await inventoryAuditModel.findOne({ mo_no: moNo, year_month: currentMonth }).lean()
		return { qty: audit.size_ledger[size].stocked_in_qty }
	}

	function moId(): string {
		const moNo = `EXCHANGE-${randomUUID().replaceAll('-', '')}`
		return fixtureMos.includes(moNo) ? moId() : moNo
	}

	function epcId(): string {
		const epc = `303400${randomUUID().replaceAll('-', '').slice(0, 18)}`
		return fixtureEpcs.includes(epc) ? epcId() : epc
	}
})
