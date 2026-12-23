import { InjectTransactionHost, TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { Inject, Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { format } from 'date-fns'
import { flatten, unflatten } from 'flat'
import { omitBy, pick, pickBy } from 'lodash'
import { AnyBulkWriteOperation, mongo, MongooseBulkWriteOptions, type FilterQuery } from 'mongoose'

import { getLiteralField, setLiteralField } from '@common/helpers/mongo-literal-field'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { incrementSizeLedger, parseSizeLedgerPath } from '@modules/_shared/helpers/size-ledger-transformer.helper'
import { NoManfacturingOrderLedgerUpdatedException } from '@modules/finished-goods/application/exceptions/no-manufacturing-order-ledger-updated.exception'
import { NoStockTransactionRolledbackException } from '@modules/finished-goods/application/exceptions/no-stock-transaction-rolledback.exception'
import {
	IInventoryLedgerRepository,
	IPendingInventoryFluctuation,
	ISizeLedgerFluctuation
} from '@modules/finished-goods/application/ports/inventory-ledger.repository.port'
import { IInoutboundTransaction } from '@modules/finished-goods/application/types'
import { ElectronicProductCode } from '@modules/finished-goods/domain/value-objects/epc.vo'
import {
	IInventoryAuditRepository,
	INVENTORY_AUDIT_REPOSITORY
} from '@modules/inventory/application/ports/inventory-audit.repository.port'
import {
	ManufacturingOrder,
	ManufacturingOrderDocument,
	ManufacturingOrderModel
} from '@modules/order/schemas/manufacturing-order.schema'
import { PurchaseOrder, PurchaseOrderModel } from '@modules/order/schemas/purchase-order.schema'
import { DailyMoInventoryLedger, DailyMoInventoryLedgerModel } from '../schemas/daily-mo-inventory-ledger.schema'
import { DailyPoShippingProgress, DailyPoShippingProgressModel } from '../schemas/daily-po-shipping-progress.schema'
import { FinishedGoodsEpc, FinishedGoodsEpcModel } from '../schemas/finished-goods-epc.schema'
import { pendingInventoryFluctuationPipeline } from './pipelines/pending-inventory-fluctuation.pipeline'

type InventoryFluctuationIncrementKey =
	`size_ledger.${string}.${'stocked_in_qty' | 'total_recall_tx' | 'total_return_tx' | 'shipped_out_qty'}`

@Injectable()
export class InventoryLedgerRepository implements IInventoryLedgerRepository {
	constructor(
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel,
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly manufacturingOrderModel: ManufacturingOrderModel,
		@InjectModel(DailyMoInventoryLedger.name, DATA_WAREHOUSE_CONNECTION)
		private readonly dailyMoInventoryLedgerModel: DailyMoInventoryLedgerModel,
		@InjectModel(DailyPoShippingProgress.name, DATA_WAREHOUSE_CONNECTION)
		private readonly dailyPoShippingProgressModel: DailyPoShippingProgressModel,
		@InjectModel(PurchaseOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly purchaseOrderModel: PurchaseOrderModel,
		@Inject(INVENTORY_AUDIT_REPOSITORY)
		private readonly inventoryAuditRepository: IInventoryAuditRepository,
		@InjectTransactionHost(DATA_WAREHOUSE_CONNECTION)
		private readonly txHost: TransactionHost<TransactionalAdapterMongoose>
	) {}

	private createInventoryIncrementExpression(
		change: IPendingInventoryFluctuation | Pick<IPendingInventoryFluctuation, 'mo_no' | 'size_ledger'>
	): Record<InventoryFluctuationIncrementKey, mongo.NumericType> {
		return flatten<
			Pick<IPendingInventoryFluctuation, 'size_ledger'>,
			Record<InventoryFluctuationIncrementKey, mongo.NumericType>
		>(pick(change, 'size_ledger'))
	}

	private createInventoryDecrementExpression(
		change: IPendingInventoryFluctuation | { size_ledger: Partial<Pick<IPendingInventoryFluctuation, 'size_ledger'>> }
	): Record<InventoryFluctuationIncrementKey, mongo.NumericType> {
		const decrementExpression = flatten<
			IPendingInventoryFluctuation | { size_ledger: Partial<Pick<IPendingInventoryFluctuation, 'size_ledger'>> },
			Record<InventoryFluctuationIncrementKey, mongo.NumericType>
		>(pick(change, 'size_ledger'))
		for (const field in decrementExpression) {
			if (field in decrementExpression && decrementExpression[field] !== 0)
				decrementExpression[field] = -decrementExpression[field]
		}
		return decrementExpression
	}

	private createManufacturingOrderQuantityConditions(
		delta: Record<InventoryFluctuationIncrementKey, mongo.NumericType>
	) {
		const sizes = new Set(Object.keys(delta).map((path) => parseSizeLedgerPath(path).size))
		return Array.from(sizes, (size) => {
			const sizePath = `size_ledger.${size}` as const
			const sizeValue = size.includes('.') ? getLiteralField('$size_ledger', size) : null
			const fieldValue = (field: string) => (sizeValue ? getLiteralField(sizeValue, field) : `$${sizePath}.${field}`)
			const after = (field: 'stocked_in_qty' | 'total_return_tx' | 'total_recall_tx' | 'shipped_out_qty') => {
				const path = `${sizePath}.${field}` as const
				return { $add: [{ $ifNull: [fieldValue(field), 0] }, delta[path] ?? 0] }
			}
			const effectiveInbound = {
				$subtract: [{ $add: [after('stocked_in_qty'), after('total_return_tx')] }, after('total_recall_tx')]
			}
			const shippedOut = after('shipped_out_qty')
			const orderQty = fieldValue('order_qty')
			return {
				$and: [
					{ $isNumber: orderQty },
					{ $gte: [shippedOut, 0] },
					{ $lte: [shippedOut, effectiveInbound] },
					{ $lte: [effectiveInbound, orderQty] }
				]
			}
		})
	}

	private hasLiteralSize(increments: Record<string, unknown>): boolean {
		return Object.keys(increments).some((path) => parseSizeLedgerPath(path).size.includes('.'))
	}

	private sizeLedgerChanges(increments: Record<string, mongo.NumericType>) {
		const sizes: Record<string, ISizeLedgerFluctuation> = {}
		for (const [path, value] of Object.entries(increments)) {
			const { size, field } = parseSizeLedgerPath(path)
			sizes[size] ??= { stocked_in_qty: 0, total_recall_tx: 0, total_return_tx: 0, shipped_out_qty: 0 }
			if (
				field !== 'stocked_in_qty' &&
				field !== 'total_recall_tx' &&
				field !== 'total_return_tx' &&
				field !== 'shipped_out_qty'
			)
				throw new Error(`Invalid inventory ledger field: ${field}`)
			sizes[size][field] = Number(value)
		}
		return sizes
	}

	private createManufacturingOrderGuardFilter(
		change: IPendingInventoryFluctuation,
		delta: Record<InventoryFluctuationIncrementKey, mongo.NumericType>
	): FilterQuery<ManufacturingOrderDocument> {
		return {
			mo_no: change.mo_no,
			factory_shoes_style: change.factory_shoes_style,
			color_sn: change.color_sn,
			$expr: { $and: this.createManufacturingOrderQuantityConditions(delta) }
		}
	}

	public async getPendingInventoryFluctuation(
		scannedEpcs: Array<ElectronicProductCode>
	): Promise<IPendingInventoryFluctuation | Array<IPendingInventoryFluctuation>> {
		const aggregated = await this.finishedGoodsEpcModel
			.aggregate<{
				mo_no: string
				po: string | undefined | null
				factory_shoes_style: string
				color_sn: string
				size_ledger: Record<
					string,
					{ stocked_in_qty: number; total_recall_tx: number; total_return_tx: number; shipped_out_qty: number }
				>
			}>(pendingInventoryFluctuationPipeline(scannedEpcs))
			.read('primary')
			.session(this.txHost.tx)

		return aggregated.length === 1 ? aggregated[0] : aggregated
	}

	/**
	 * Ghi nhận biến động tồn kho cho một lần nhập kho (stock-in).
	 *
	 * Cập nhật tuần tự: số lượng trên `ManufacturingOrder` (có guard giới hạn),
	 * sổ cái ngày `DailyMoInventoryLedger` (upsert) và audit tồn kho.
	 *
	 * @remarks
	 * Method này **không** tự mở hay commit transaction. Phải được gọi trong ngữ cảnh
	 * `@Transactional(DATA_WAREHOUSE_CONNECTION)`; mọi thao tác dùng chung session
	 * `this.txHost.tx`, nên rollback sẽ hoàn tác tất cả.
	 *
	 * @param transactionId - ID giao dịch stock-in, dùng làm key trong `transaction_history`.
	 * @param pendingStockInEpcs - Danh sách EPC chờ nhập kho (cùng một MO, assembly line, storage location).
	 * @returns Biến động tồn kho (`mo_no`, `size_ledger`, ...) đã được áp dụng.
	 * @throws {ExcessInboundOrderException} Khi số lượng nhập vượt giới hạn của manufacturing order.
	 */
	public async commitInventoryLedgerOnStockIn(
		transactionId: string,
		pendingStockInEpcs: Array<ElectronicProductCode>
	) {
		const pendingInventoryFluctuation = (await this.getPendingInventoryFluctuation(
			pendingStockInEpcs
		)) as IPendingInventoryFluctuation

		const incrementExpression = this.createInventoryIncrementExpression(pendingInventoryFluctuation)
		const txSizeLedger = pendingInventoryFluctuation.size_ledger
		for (const size in txSizeLedger) {
			delete txSizeLedger[size].shipped_out_qty
		}

		const inventoryUpdate = await this.manufacturingOrderModel.updateOne(
			this.createManufacturingOrderGuardFilter(pendingInventoryFluctuation, incrementExpression),
			this.hasLiteralSize(incrementExpression)
				? [
						{
							$set: {
								size_ledger: incrementSizeLedger(incrementExpression),
								revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
							}
						}
					]
				: { $inc: { ...incrementExpression, revision: 1 } },
			{ session: this.txHost.tx }
		)

		if (inventoryUpdate.matchedCount !== 1)
			throw new NoManfacturingOrderLedgerUpdatedException('Failed to update manufacturing order ledger on stock-in')

		const date = format(new Date(), 'yyyy-MM-dd')

		const dailyIncrements = omitBy(incrementExpression, (_, key) => key.endsWith('shipped_out_qty'))
		const transaction = {
			time: format(new Date(), 'HH:mm'),
			tx_type: 'stock_in',
			assembly_line: pendingStockInEpcs.at(0).getAssemblyLine('id'),
			storage_location: pendingStockInEpcs.at(0).getStorageLocation('id'),
			size_ledger: txSizeLedger,
			voided: false
		}
		await this.dailyMoInventoryLedgerModel.updateOne(
			{ date, mo_no: pendingInventoryFluctuation.mo_no },
			this.hasLiteralSize(dailyIncrements)
				? [
						{
							$set: {
								size_ledger: incrementSizeLedger(dailyIncrements),
								[`transaction_history.${transactionId}`]: { $literal: transaction }
							}
						}
					]
				: {
						$setOnInsert: { mo_no: pendingInventoryFluctuation.mo_no, date },
						$inc: dailyIncrements,
						[`transaction_history.${transactionId}`]: transaction
					},
			{ upsert: true, session: this.txHost.tx }
		)
		await this.inventoryAuditRepository.updateInventoryAuditFluctuation(pendingInventoryFluctuation)
		return pendingInventoryFluctuation
	}

	public async commitInventoryLedgerOnStockOut(
		pendingShipOutEpcs: Array<ElectronicProductCode>
	): Promise<IPendingInventoryFluctuation[]> {
		const bulkWriteConcernSettings: mongo.BulkWriteOptions & MongooseBulkWriteOptions = {
			session: this.txHost.tx,
			ordered: false,
			timestamps: true
		}

		const pendingInventoryFluctuation = await this.getPendingInventoryFluctuation(pendingShipOutEpcs)

		const fluctuation = Array.isArray(pendingInventoryFluctuation)
			? pendingInventoryFluctuation
			: [pendingInventoryFluctuation]

		const bulkWriteMasterFluctuationOperator: AnyBulkWriteOperation<ManufacturingOrderDocument>[] = fluctuation.map(
			(mo) => {
				const incrementExpression = pickBy(this.createInventoryIncrementExpression(mo), (_, key) => {
					return key.endsWith('shipped_out_qty')
				})
				return {
					updateOne: {
						filter: this.createManufacturingOrderGuardFilter(mo, incrementExpression),
						update: this.hasLiteralSize(incrementExpression)
							? [
									{
										$set: {
											size_ledger: incrementSizeLedger(incrementExpression),
											revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
										}
									}
								]
							: { $inc: { ...incrementExpression, revision: 1 } }
					}
				}
			}
		)

		const inventoryUpdate = await this.manufacturingOrderModel.bulkWrite(
			bulkWriteMasterFluctuationOperator,
			bulkWriteConcernSettings
		)
		if (inventoryUpdate.matchedCount !== fluctuation.length) throw new NoManfacturingOrderLedgerUpdatedException()

		await this.inventoryAuditRepository.updateInventoryAuditFluctuation(fluctuation)

		return fluctuation
	}

	public async commitInventoryLedgerOnRecall(
		transactionId: string,
		pendingRecallEpcs: Array<ElectronicProductCode>
	): Promise<IPendingInventoryFluctuation> {
		const pendingInventoryFluctuation = (await this.getPendingInventoryFluctuation(
			pendingRecallEpcs
		)) as IPendingInventoryFluctuation

		const date = format(new Date(), 'yyyy-MM-dd')

		const incrementExpression = this.createInventoryIncrementExpression(pendingInventoryFluctuation)
		const txSizeLedger = { ...pendingInventoryFluctuation.size_ledger }

		for (const size in txSizeLedger) {
			delete txSizeLedger[size].shipped_out_qty
		}

		const recallIncrement = pickBy(incrementExpression, (_, key) => key.endsWith('total_recall_tx'))
		const inventoryUpdate = await this.manufacturingOrderModel.updateOne(
			this.createManufacturingOrderGuardFilter(pendingInventoryFluctuation, recallIncrement),
			this.hasLiteralSize(recallIncrement)
				? [
						{
							$set: {
								size_ledger: incrementSizeLedger(recallIncrement),
								revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
							}
						}
					]
				: { $inc: { ...recallIncrement, revision: 1 } },
			{ session: this.txHost.tx }
		)
		if (inventoryUpdate.matchedCount !== 1)
			throw new NoManfacturingOrderLedgerUpdatedException('Insufficient manufacturing-order inventory for recall')

		const transaction = {
			date,
			time: format(new Date(), 'HH:mm'),
			tx_type: 'recall',
			size_ledger: txSizeLedger,
			voided: false
		}
		await this.dailyMoInventoryLedgerModel.updateOne(
			{ mo_no: pendingInventoryFluctuation.mo_no, date },
			this.hasLiteralSize(incrementExpression)
				? [
						{
							$set: {
								size_ledger: incrementSizeLedger(incrementExpression),
								[`transaction_history.${transactionId}`]: { $literal: transaction }
							}
						}
					]
				: {
						$setOnInsert: { date, mo_no: pendingInventoryFluctuation.mo_no },
						$inc: incrementExpression,
						[`transaction_history.${transactionId}`]: transaction
					},
			{ session: this.txHost.tx, upsert: true }
		)

		await this.inventoryAuditRepository.updateInventoryAuditFluctuation(pendingInventoryFluctuation)

		return pendingInventoryFluctuation
	}

	async getInboundTransactionHistory(
		transactionId: string
	): Promise<(IInoutboundTransaction<'inbound'> & { date: string }) | undefined> {
		const ledger = await this.dailyMoInventoryLedgerModel
			.findOne({ [`transaction_history.${transactionId}`]: { $exists: true } })
			.read('primary')
			.session(this.txHost.tx)
			.exec()
		if (!ledger) return undefined

		const history = ledger.transaction_history.get(transactionId)
		if (!history) return undefined

		const changes = Object.fromEntries(
			Object.entries(history.size_ledger).map(([size, fluctuation]) => [
				size,
				{
					stocked_in_qty: fluctuation.stocked_in_qty ?? 0,
					total_recall_tx: fluctuation.total_recall_tx ?? 0,
					total_return_tx: fluctuation.total_return_tx ?? 0,
					shipped_out_qty: 0
				}
			])
		)
		const tx_type =
			history.tx_type ??
			(Object.values(changes).some((size) => size.stocked_in_qty > 0 || size.total_return_tx > 0)
				? 'stock_in'
				: 'recall')
		const qty = Object.values(changes).reduce(
			(sum, size) =>
				sum + (tx_type === 'stock_in' ? size.stocked_in_qty + size.total_return_tx : size.total_recall_tx),
			0
		)

		return {
			id: transactionId,
			mo_no: ledger.mo_no,
			qty,
			tx_at: `${ledger.date} ${history.time}:00`,
			tx_type,
			changes,
			voided: history.voided ?? false,
			date: ledger.date
		}
	}

	async getOutboundTransactionHistory(
		transactionId: string
	): Promise<(IInoutboundTransaction<'outbound'> & { date: string }) | undefined> {
		const ledger = await this.dailyPoShippingProgressModel
			.findOne({ [`transaction_history.${transactionId}`]: { $exists: true } })
			.read('primary')
			.session(this.txHost.tx)
			.exec()
		if (!ledger) return undefined

		const history = ledger.transaction_history.get(transactionId)
		if (!history) return undefined

		const changes = Object.entries(history.packing).map(([mo_no, packing]) => ({
			mo_no,
			size_ledger: Object.fromEntries(
				Object.entries(packing).map(([size, shipped_out_qty]) => [size, { shipped_out_qty }])
			)
		}))
		const qty = changes.reduce(
			(sum, change) =>
				sum + Object.values(change.size_ledger).reduce((sizeSum, item) => sizeSum + item.shipped_out_qty, 0),
			0
		)

		return {
			id: transactionId,
			po: ledger.po,
			qty,
			tx_at: `${ledger.date} ${history.time}:00`,
			tx_type: 'stock_out',
			changes,
			voided: history.voided ?? false,
			date: ledger.date
		}
	}

	private createRollbackCounterConditions(
		decrementExpression: Record<string, mongo.NumericType>
	): Array<Record<string, unknown>> {
		return Object.entries(decrementExpression).map(([path, decrement]) => {
			const { size, field } = parseSizeLedgerPath(path)
			const value = size.includes('.') ? getLiteralField(getLiteralField('$size_ledger', size), field) : `$${path}`
			return { $gte: [{ $ifNull: [value, 0] }, -Number(decrement)] }
		})
	}

	async rollbackInboundFluctuation({ id, mo_no, changes, tx_at }: IInoutboundTransaction<'inbound'>) {
		const decrementExpression = this.createInventoryDecrementExpression({
			mo_no,
			size_ledger: changes
		})
		const date = tx_at.slice(0, 10)
		const decrementConditions = this.createRollbackCounterConditions(decrementExpression)

		const dailyLedgerUpdate = await this.dailyMoInventoryLedgerModel.updateOne(
			{
				mo_no,
				date,
				[`transaction_history.${id}`]: { $exists: true },
				[`transaction_history.${id}.voided`]: { $ne: true },
				$expr: { $and: decrementConditions }
			},
			this.hasLiteralSize(decrementExpression)
				? [
						{
							$set: {
								size_ledger: incrementSizeLedger(decrementExpression),
								[`transaction_history.${id}.voided`]: true
							}
						}
					]
				: { $inc: decrementExpression, $set: { [`transaction_history.${id}.voided`]: true } },
			{ session: this.txHost.tx }
		)
		if (dailyLedgerUpdate.matchedCount !== 1)
			throw new NoStockTransactionRolledbackException('Inbound transaction counters are no longer rollbackable')

		const manufacturingOrderUpdate = await this.manufacturingOrderModel.updateOne(
			{
				mo_no,
				$expr: {
					$and: [...decrementConditions, ...this.createManufacturingOrderQuantityConditions(decrementExpression)]
				}
			},
			this.hasLiteralSize(decrementExpression)
				? [
						{
							$set: {
								size_ledger: incrementSizeLedger(decrementExpression),
								revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
							}
						}
					]
				: { $inc: { ...decrementExpression, revision: 1 } },
			{ session: this.txHost.tx }
		)
		if (manufacturingOrderUpdate.matchedCount !== 1)
			throw new NoStockTransactionRolledbackException('Manufacturing-order counters are no longer rollbackable')

		await this.inventoryAuditRepository.updateInventoryAuditFluctuation(
			this.hasLiteralSize(decrementExpression)
				? { mo_no, size_ledger: this.sizeLedgerChanges(decrementExpression) }
				: { mo_no, ...unflatten(decrementExpression, { object: true }) }
		)
	}

	public async rollbackOutboundFluctuation({ id, po, changes, tx_at }: IInoutboundTransaction<'outbound'>) {
		const date = tx_at.slice(0, 10)
		const decrementExpressionMap = new Map(
			changes.map((change) => [
				change.mo_no,

				this.createInventoryDecrementExpression({
					mo_no: change.mo_no,
					size_ledger: change.size_ledger
				})
			])
		)

		const dailyDecrementExpression = changes.reduce<Record<string, mongo.NumericType>>((acc, change) => {
			for (const [size, { shipped_out_qty }] of Object.entries(change.size_ledger))
				acc[`shipping_progress.${change.mo_no}.${size}`] =
					Number(acc[`shipping_progress.${change.mo_no}.${size}`] ?? 0) - shipped_out_qty
			return acc
		}, {})
		const literalSizes = changes.some((change) => Object.keys(change.size_ledger).some((size) => size.includes('.')))
		const dailyChanges = new Map<string, Map<string, number>>()
		const poChanges = new Map<string, number>()
		for (const change of changes) {
			const sizes = dailyChanges.get(change.mo_no) ?? new Map<string, number>()
			for (const [size, { shipped_out_qty }] of Object.entries(change.size_ledger)) {
				sizes.set(size, (sizes.get(size) ?? 0) + shipped_out_qty)
				poChanges.set(size, (poChanges.get(size) ?? 0) + shipped_out_qty)
			}
			dailyChanges.set(change.mo_no, sizes)
		}
		const dailyConditions = literalSizes
			? [...dailyChanges].flatMap(([mo, sizes]) =>
					[...sizes].map(([size, quantity]) => ({
						$gte: [{ $ifNull: [getLiteralField(getLiteralField('$shipping_progress', mo), size), 0] }, quantity]
					}))
				)
			: Object.entries(dailyDecrementExpression).map(([path, decrement]) => ({
					$gte: [{ $ifNull: [`$${path}`, 0] }, -Number(decrement)]
				}))
		let dailyProgress: string | Record<string, unknown> = '$shipping_progress'
		if (literalSizes) {
			for (const [mo, sizes] of dailyChanges) {
				dailyProgress = setLiteralField(dailyProgress, mo, (previous) => {
					let progress: Record<string, unknown> = previous
					for (const [size, quantity] of sizes)
						progress = setLiteralField(progress, size, (balance) => ({
							$subtract: [{ $ifNull: [balance, 0] }, quantity]
						}))
					return progress
				})
			}
		}
		const dailyLedgerUpdate = await this.dailyPoShippingProgressModel.updateOne(
			{
				po,
				date,
				[`transaction_history.${id}`]: { $exists: true },
				[`transaction_history.${id}.voided`]: { $ne: true },
				$expr: { $and: dailyConditions }
			},
			literalSizes
				? [{ $set: { shipping_progress: dailyProgress, [`transaction_history.${id}.voided`]: true } }]
				: { $inc: dailyDecrementExpression, $set: { [`transaction_history.${id}.voided`]: true } },
			{ session: this.txHost.tx }
		)
		if (dailyLedgerUpdate.matchedCount !== 1)
			throw new NoStockTransactionRolledbackException('Outbound transaction history is no longer rollbackable')

		const purchaseOrderDecrementExpression = changes.reduce<Record<string, mongo.NumericType>>((acc, change) => {
			for (const [size, { shipped_out_qty }] of Object.entries(change.size_ledger))
				acc[`shipping_progress.${size}.shipped_out_qty`] =
					Number(acc[`shipping_progress.${size}.shipped_out_qty`] ?? 0) - shipped_out_qty
			return acc
		}, {})
		const purchaseOrderConditions = literalSizes
			? [...poChanges].map(([size, quantity]) => ({
					$gte: [
						{ $ifNull: [getLiteralField(getLiteralField('$shipping_progress', size), 'shipped_out_qty'), 0] },
						quantity
					]
				}))
			: Object.entries(purchaseOrderDecrementExpression).map(([path, decrement]) => ({
					$gte: [{ $ifNull: [`$${path}`, 0] }, -Number(decrement)]
				}))
		let purchaseOrderProgress: string | Record<string, unknown> = '$shipping_progress'
		if (literalSizes) {
			for (const [size, quantity] of poChanges)
				purchaseOrderProgress = setLiteralField(purchaseOrderProgress, size, (previous) => ({
					$mergeObjects: [
						{ $ifNull: [previous, {}] },
						{
							shipped_out_qty: {
								$subtract: [{ $ifNull: [getLiteralField(previous, 'shipped_out_qty'), 0] }, quantity]
							}
						}
					]
				}))
		}
		const purchaseOrderUpdate = await this.purchaseOrderModel.updateOne(
			{ po, $expr: { $and: purchaseOrderConditions } },
			literalSizes
				? [{ $set: { shipping_progress: purchaseOrderProgress } }]
				: { $inc: purchaseOrderDecrementExpression },
			{ session: this.txHost.tx }
		)
		if (purchaseOrderUpdate.matchedCount !== 1)
			throw new NoStockTransactionRolledbackException('Purchase-order counters are no longer rollbackable')

		const manufacturingOrderUpdates = await this.manufacturingOrderModel.bulkWrite(
			Array.from(decrementExpressionMap, ([manufacturingOrder, decrementExpression]) => ({
				updateOne: {
					filter: {
						mo_no: manufacturingOrder,
						$expr: {
							$and: [
								...this.createRollbackCounterConditions(decrementExpression),
								...this.createManufacturingOrderQuantityConditions(decrementExpression)
							]
						}
					},
					update: this.hasLiteralSize(decrementExpression)
						? [
								{
									$set: {
										size_ledger: incrementSizeLedger(decrementExpression),
										revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
									}
								}
							]
						: { $inc: { ...decrementExpression, revision: 1 } }
				}
			})),
			{ session: this.txHost.tx, ordered: false }
		)
		if (manufacturingOrderUpdates.matchedCount !== decrementExpressionMap.size)
			throw new NoStockTransactionRolledbackException('Manufacturing-order counters are no longer rollbackable')

		await Promise.all(
			Array.from(decrementExpressionMap, async ([manufacturingOrder, decrementExpression]) => {
				await this.inventoryAuditRepository.updateInventoryAuditFluctuation(
					this.hasLiteralSize(decrementExpression)
						? { mo_no: manufacturingOrder, size_ledger: this.sizeLedgerChanges(decrementExpression) }
						: { mo_no: manufacturingOrder, ...unflatten(decrementExpression, { object: true }) }
				)
			})
		)
	}
}
