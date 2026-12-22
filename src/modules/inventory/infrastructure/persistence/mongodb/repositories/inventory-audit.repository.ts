import { InjectTransactionHost, Propagation, Transactional, TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { ConflictException, Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { addMonths, format } from 'date-fns'
import omit from 'lodash/omit'
import { AnyBulkWriteOperation, mongo, Types, type ClientSession } from 'mongoose'
import { randomUUID } from 'node:crypto'

import { incrementSizeLedger, parseSizeLedgerPath, setLiteralField } from '@common/helpers/mongo-literal-field'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { IPendingInventoryFluctuation } from '@modules/finished-goods/application/ports/inventory-ledger.repository.port'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import {
	DailyMoInventoryLedger,
	DailyMoInventoryLedgerModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/daily-mo-inventory-ledger.schema'
import {
	DailyPoShippingProgress,
	DailyPoShippingProgressModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/daily-po-shipping-progress.schema'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { IInventoryReportResponse, IManufacturingOrderInventoryLedger } from '@modules/inventory/application/interfaces'
import { IInventoryAuditRepository } from '@modules/inventory/application/ports/inventory-audit.repository.port'
import { IInventoryClosureRepository } from '@modules/inventory/application/ports/inventory-closure.repository.port'
import { InventoryClosureStatus } from '@modules/inventory/domain/constants'
import { ClosureLockExpiredException } from '@modules/inventory/domain/exceptions/closure-lock-expired.exception'
import { DuplicatedCheckoutProcessException } from '@modules/inventory/domain/exceptions/duplicated-checkout-process.exception'
import {
	CheckOutInventoryAuditModel,
	CheckoutInventoryRecord,
	CheckoutInventorySources,
	CheckoutShippingRecord
} from '@modules/inventory/domain/models/checkout-inventory-audit.model'
import {
	InventoryAuditSize,
	mergeRollbackInventory
} from '@modules/inventory/domain/models/inventory-audit-rollback-merge'
import {
	getInventoryClosureSchedule,
	inventoryClosureNow
} from '@modules/inventory/domain/models/inventory-closure-schedule'
import { ManufacturingOrder, ManufacturingOrderModel } from '@modules/order/schemas/manufacturing-order.schema'
import { MoInventoryAudit, MoInventoryAuditDocument, MoInventoryAuditModel } from '../schemas/inventory-audit.schema'
import {
	InventoryAuditControl,
	InventoryAuditControlModel,
	InventoryAuditOperationLock,
	InventoryAuditOperationLockModel,
	InventoryAuditRollbackSnapshot,
	InventoryAuditRollbackSnapshotModel,
	InventoryAuditWriteGuard,
	InventoryAuditWriteGuardModel
} from '../schemas/inventory-closure.schema'
import { guardInventoryAuditWrites } from './inventory-audit-write-guard'

interface RollbackAuditRecord extends CheckoutInventoryRecord {
	_id?: Types.ObjectId
	mo_no: string
	year_month: string
	inventory_closure_status: 'pending' | 'completed'
	size_ledger: Record<string, InventoryAuditSize>
	storage_locations?: Types.ObjectId[]
	supplemental_edit_fields?: Record<
		string,
		Partial<Record<'supplemental_stocked_in_qty' | 'supplemental_shipped_out_qty', boolean>>
	>
	rollback_month?: string
	checked_out_at?: Date
	revision?: number
}

@Injectable()
export class InventoryAuditRepository implements IInventoryAuditRepository, IInventoryClosureRepository {
	constructor(
		@InjectTransactionHost(DATA_WAREHOUSE_CONNECTION)
		private readonly txHost: TransactionHost<TransactionalAdapterMongoose>,
		@InjectModel(MoInventoryAudit.name, DATA_WAREHOUSE_CONNECTION)
		private readonly moInventoryAuditModel: MoInventoryAuditModel,
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly manufacturingOrderModel: ManufacturingOrderModel,
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel,
		@InjectModel(DailyMoInventoryLedger.name, DATA_WAREHOUSE_CONNECTION)
		private readonly dailyMoInventoryLedgerModel: DailyMoInventoryLedgerModel,
		@InjectModel(DailyPoShippingProgress.name, DATA_WAREHOUSE_CONNECTION)
		private readonly dailyPoShippingProgressModel: DailyPoShippingProgressModel,
		@InjectModel(InventoryAuditControl.name, DATA_WAREHOUSE_CONNECTION)
		private readonly controlModel: InventoryAuditControlModel,
		@InjectModel(InventoryAuditRollbackSnapshot.name, DATA_WAREHOUSE_CONNECTION)
		private readonly snapshotModel: InventoryAuditRollbackSnapshotModel,
		@InjectModel(InventoryAuditOperationLock.name, DATA_WAREHOUSE_CONNECTION)
		private readonly lockModel: InventoryAuditOperationLockModel,
		@InjectModel(InventoryAuditWriteGuard.name, DATA_WAREHOUSE_CONNECTION)
		private readonly writeGuardModel: InventoryAuditWriteGuardModel
	) {}

	public async getMonthlyInventoryAudit(
		month: string,
		manufacturingOrders: Array<string> = []
	): Promise<IInventoryReportResponse> {
		const isPlaceholder = false
		const currentYearMonth = format(inventoryClosureNow(), 'yyyy-MM')

		let data = await this.moInventoryAuditModel
			.find({
				year_month: month,
				...(manufacturingOrders.length > 0 && { mo_no: { $in: manufacturingOrders } })
			})
			.lean({ virtuals: true })
			.populate([
				{
					path: 'mo_specification',
					select: 'brand_name factory_code_produce factory_shoes_style cust_shoes_style color_sn order_qty'
				},
				{
					path: 'storage_locations'
				}
			])
			.exec()

		if (month === currentYearMonth) {
			const state = await this.controlModel.findOne({ _id: 'checkout' }).lean().exec()
			if (state?.rollback_month) {
				const snapshots = await this.snapshotModel
					.find({
						rollback_month: state.rollback_month,
						...(manufacturingOrders.length > 0 && { mo_no: { $in: manufacturingOrders } })
					})
					.lean<typeof data>()
					.exec()
				await this.moInventoryAuditModel.populate(snapshots, [
					{
						path: 'mo_specification',
						select: 'brand_name factory_code_produce factory_shoes_style cust_shoes_style color_sn order_qty',
						options: { lean: true }
					},
					{ path: 'storage_locations', options: { lean: true } }
				])
				const liveByMo = new Map(data.map((item) => [item.mo_no, item]))
				const combined = snapshots.map((snapshot) => {
					const live = liveByMo.get(snapshot.mo_no)
					liveByMo.delete(snapshot.mo_no)
					const sizeLedger = { ...snapshot.size_ledger }
					for (const [size, changed] of Object.entries(live?.size_ledger ?? {})) {
						const saved = snapshot.size_ledger[size]
						if (!saved) {
							sizeLedger[size] = changed
							continue
						}
						const merged = mergeRollbackInventory(
							saved,
							saved,
							changed,
							live?.supplemental_edit_fields?.[size] ?? {}
						)
						sizeLedger[size] = {
							...merged,
							final_inventory_qty:
								merged.beginning_inventory_qty +
								merged.stocked_in_qty -
								merged.shipped_out_qty +
								merged.supplemental_stocked_in_qty -
								merged.supplemental_shipped_out_qty
						}
					}
					return { ...snapshot, ...live, size_ledger: sizeLedger }
				})
				data = [...combined, ...liveByMo.values()]
			}
		}

		const mappedData = data
			.map((item) => {
				const sizeLedger = Object.entries(item.size_ledger)
					.sort(([size1], [size2]) => size1.localeCompare(size2, undefined, { numeric: true }))
					.map(([size, fluctuation]) => {
						return {
							size_numcode: size,
							order_qty: fluctuation.order_qty,
							beginning_inventory_qty: fluctuation.beginning_inventory_qty,
							stocked_in_qty: fluctuation.stocked_in_qty,
							shipped_out_qty: fluctuation.shipped_out_qty,
							supplemental_stocked_in_qty: fluctuation.supplemental_stocked_in_qty,
							supplemental_shipped_out_qty: fluctuation.supplemental_shipped_out_qty,
							final_inventory_qty:
								fluctuation.beginning_inventory_qty +
								fluctuation.stocked_in_qty -
								fluctuation.shipped_out_qty +
								fluctuation.supplemental_stocked_in_qty -
								fluctuation.supplemental_shipped_out_qty
						}
					})

				const totalBeginningInventoryQty = sizeLedger.reduce((acc, curr) => acc + curr.beginning_inventory_qty, 0)
				const totalStockedInQty = sizeLedger.reduce((acc, curr) => acc + curr.stocked_in_qty, 0)
				const totalShippedOutQty = sizeLedger.reduce((acc, curr) => acc + curr.shipped_out_qty, 0)
				const totalSupplementalStockedInQty = sizeLedger.reduce(
					(acc, curr) => acc + curr.supplemental_stocked_in_qty - curr.supplemental_shipped_out_qty,
					0
				)

				return {
					mo_no: item.mo_no,
					order_qty: item.mo_specification?.order_qty,
					brand_name: item.mo_specification?.brand_name,
					factory_shoes_style: item.mo_specification?.factory_shoes_style,
					cust_shoes_style: item.mo_specification?.cust_shoes_style,
					color_sn: item.mo_specification?.color_sn,
					inventory_closure_status: item.inventory_closure_status,
					beginning_inventory_qty: totalBeginningInventoryQty,
					total_stocked_in_qty: totalStockedInQty,
					total_shipped_out_qty: totalShippedOutQty,
					total_supplemental_qty: totalSupplementalStockedInQty,
					storage_locations: item.storage_locations,
					final_inventory_qty:
						totalBeginningInventoryQty + totalStockedInQty - totalShippedOutQty + totalSupplementalStockedInQty,
					size_ledger: sizeLedger
				} satisfies IManufacturingOrderInventoryLedger
			})
			.filter((item) =>
				isPlaceholder
					? item.final_inventory_qty !== 0
					: item.beginning_inventory_qty !== 0 ||
						item.total_stocked_in_qty !== 0 ||
						item.total_stocked_in_qty !== 0 ||
						item.total_supplemental_qty !== 0 ||
						item.final_inventory_qty !== 0
			)

		let isRollbackEligible = !isPlaceholder && (await this.canRollbackCheckout(month, inventoryClosureNow()))
		if (isRollbackEligible) {
			const activeLock = await this.lockModel
				.findOne({ _id: 'checkout', owner: { $exists: true }, expires_at: { $gt: new Date() } })
				.lean()
				.exec()
			isRollbackEligible = activeLock === null
		}
		const isClosed = mappedData.every((item) => item.inventory_closure_status === 'completed')

		return { values: mappedData, isClosed, isPlaceholder, isRollbackEligible }
	}

	private async canRollbackCheckout(month: string, now: Date, session?: ClientSession): Promise<boolean> {
		const records = await this.moInventoryAuditModel
			.find({ year_month: month }, { inventory_closure_status: 1, checked_out_at: 1 })
			.session(session)
			.lean<Array<Pick<RollbackAuditRecord, 'inventory_closure_status' | 'checked_out_at'>>>()
			.exec()
		return CheckOutInventoryAuditModel.canRollback(month, now, records)
	}

	public async getInventoryAuditClosureStatus(month: string): Promise<InventoryClosureStatus[]> {
		const statuses = await this.moInventoryAuditModel
			.distinct('inventory_closure_status', { year_month: month })
			.session(this.txHost.tx)
			.exec()
		return statuses as InventoryClosureStatus[]
	}

	public async findOldestPendingMonth(throughMonth: string): Promise<string | undefined> {
		const oldest = await this.moInventoryAuditModel
			.findOne({ inventory_closure_status: InventoryClosureStatus.PENDING, year_month: { $lte: throughMonth } })
			.select({ year_month: 1 })
			.sort({ year_month: 1 })
			.lean()
			.exec()
		return oldest?.year_month
	}

	public async getClosureState(): Promise<{ rollback_month?: string } | null> {
		return this.controlModel.findOne({ _id: 'checkout' }).session(this.txHost.tx).lean().exec()
	}

	public async hasEarlierPendingMonth(month: string): Promise<boolean> {
		const record = await this.moInventoryAuditModel
			.findOne({ year_month: { $lt: month }, inventory_closure_status: InventoryClosureStatus.PENDING }, { _id: 1 })
			.session(this.txHost.tx)
			.lean()
			.exec()
		return record !== null
	}

	public async getClosureRecords(month: string): Promise<RollbackAuditRecord[]> {
		return this.moInventoryAuditModel
			.find({ year_month: month })
			.session(this.txHost.tx)
			.lean<RollbackAuditRecord[]>()
			.exec()
	}

	public async withClosureLock<T>(callback: (owner: string) => Promise<T>): Promise<T> {
		const owner = randomUUID()
		const now = new Date()
		try {
			await this.lockModel.updateOne(
				{ _id: 'checkout', $or: [{ owner: { $exists: false } }, { expires_at: { $lte: now } }] },
				{ $set: { owner, expires_at: new Date(now.getTime() + 300_000) } },
				{ upsert: true }
			)
		} catch (error) {
			if (error instanceof mongo.MongoServerError && error.code === 11000)
				throw new DuplicatedCheckoutProcessException()
			throw error
		}
		try {
			return await callback(owner)
		} finally {
			await this.lockModel.updateOne({ _id: 'checkout', owner }, { $unset: { owner: '', expires_at: '' } })
		}
	}

	public async fenceClosureLock(owner: string): Promise<void> {
		const now = new Date()
		const result = await this.lockModel.updateOne(
			{ _id: 'checkout', owner, expires_at: { $gt: now } },
			{ $set: { fenced_at: now } },
			{ session: this.txHost.tx }
		)
		if (result.matchedCount !== 1) throw new ClosureLockExpiredException()
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION, Propagation.RequiresNew)
	public async withClosureTransaction<T>(callback: () => Promise<T>): Promise<T> {
		return callback()
	}

	public async prepareClosure(months: string[]): Promise<void> {
		const session = this.txHost.tx
		await this.controlModel.updateOne({ _id: 'checkout' }, { $inc: { revision: 1 } }, { upsert: true, session })
		await guardInventoryAuditWrites(this.writeGuardModel, session, months)
	}

	public async persistRollback(
		month: string,
		currentMonth: string,
		snapshot: CheckoutInventoryRecord[]
	): Promise<void> {
		const session = this.txHost.tx
		if (snapshot.length > 0)
			await this.snapshotModel.insertMany(
				snapshot.map((record) => ({ ...record, rollback_month: month })),
				{ session }
			)
		await this.moInventoryAuditModel.deleteMany({ year_month: currentMonth }, { session })
		await this.moInventoryAuditModel.updateMany(
			{ year_month: month, inventory_closure_status: 'completed' },
			{ $set: { inventory_closure_status: 'pending' }, $unset: { checked_out_at: '' }, $inc: { revision: 1 } },
			{ session, timestamps: false }
		)
		await this.controlModel.updateOne({ _id: 'checkout' }, { $set: { rollback_month: month } }, { session })
	}

	public async updateInventoryAuditFluctuation(
		pendingFluctuation:
			| IPendingInventoryFluctuation
			| Pick<IPendingInventoryFluctuation, 'mo_no' | 'size_ledger'>
			| Array<IPendingInventoryFluctuation>
		// storageLocation?: string
	) {
		const fluctuation = Array.isArray(pendingFluctuation) ? pendingFluctuation : [pendingFluctuation]
		const yearMonth = format(new Date(), 'yyyy-MM')
		await guardInventoryAuditWrites(
			this.writeGuardModel,
			this.txHost.tx,
			[yearMonth],
			fluctuation.map((item) => item.mo_no)
		)

		const manufacturingOrders = await this.manufacturingOrderModel
			.find({ mo_no: { $in: fluctuation.map(({ mo_no }) => mo_no) } })
			.session(this.txHost.tx)
			.read('primary')
			.lean()

		// * Lấy danh sách các vị trí lưu kho của thành phẩm theo từng MO
		const storageLocations = await this.finishedGoodsEpcModel.aggregate<{
			mo_no: string
			storage_locations: Array<Types.ObjectId>
		}>(
			[
				{
					$match: {
						scannable: true,
						status: FinishedGoodsEpcStatus.IN_STOCK,
						mo_no: { $in: fluctuation.map(({ mo_no }) => mo_no) }
					}
				},
				{ $group: { _id: '$mo_no', storage_locations: { $addToSet: '$storage_location' } } },
				{ $project: { _id: 0, mo_no: '$_id', storage_locations: 1 } }
			],
			{ readPreference: 'primary', session: this.txHost.tx }
		)

		const manufacturingOrdersMap = new Map(manufacturingOrders.map((mo) => [mo.mo_no, mo]))

		// * Cập nhật lại tồn kho trong tháng
		const monthlyInventoryBulkWriteOperator = fluctuation.reduce((acc, curr) => {
			const moInventoryFluctuation = manufacturingOrdersMap.get(curr.mo_no)

			if (!moInventoryFluctuation) return acc

			const setOnInsertExpression = Object.entries(moInventoryFluctuation.size_ledger).reduce<
				Record<string, number | string>
			>((acc, [size, fluctuation]) => {
				return {
					...acc,
					[`size_ledger.${size}.order_qty`]: fluctuation.order_qty ?? 0,
					[`size_ledger.${size}.beginning_inventory_qty`]: 0,
					...(!Object.hasOwn(curr.size_ledger, size) && {
						[`size_ledger.${size}.stocked_in_qty`]: 0,
						[`size_ledger.${size}.shipped_out_qty`]: 0
					}),
					[`size_ledger.${size}.supplemental_stocked_in_qty`]: 0,
					[`size_ledger.${size}.supplemental_shipped_out_qty`]: 0
				}
			}, {})

			const incrementExpression = Object.entries(curr.size_ledger).reduce((acc, [size, fluctuation]) => {
				return {
					...acc,
					[`size_ledger.${size}.stocked_in_qty`]:
						(fluctuation.stocked_in_qty ?? 0) -
						(fluctuation.total_recall_tx ?? 0) +
						(fluctuation.total_return_tx ?? 0),
					[`size_ledger.${size}.shipped_out_qty`]: fluctuation.shipped_out_qty ?? 0
				}
			}, {})

			if (
				[...Object.keys(moInventoryFluctuation.size_ledger), ...Object.keys(curr.size_ledger)].some((size) =>
					size.includes('.')
				)
			) {
				const initialLedger = Object.fromEntries(
					Object.entries(moInventoryFluctuation.size_ledger).map(([size, value]) => [
						size,
						{
							order_qty: value.order_qty ?? 0,
							beginning_inventory_qty: 0,
							...(!Object.hasOwn(curr.size_ledger, size) && { stocked_in_qty: 0, shipped_out_qty: 0 }),
							supplemental_stocked_in_qty: 0,
							supplemental_shipped_out_qty: 0
						}
					])
				)
				const isInsert = { $eq: [{ $type: '$_id' }, 'missing'] }
				const operator = {
					updateOne: {
						filter: { mo_no: curr.mo_no, year_month: yearMonth },
						update: [
							{
								$set: {
									inventory_closure_status: { $cond: [isInsert, 'pending', '$inventory_closure_status'] },
									storage_locations: {
										$literal: storageLocations.find(({ mo_no }) => mo_no === curr.mo_no)?.storage_locations ?? []
									},
									size_ledger: incrementSizeLedger(incrementExpression, {
										$cond: [isInsert, { $literal: initialLedger }, { $ifNull: ['$size_ledger', {}] }]
									}),
									revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
								}
							}
						],
						upsert: true
					}
				} satisfies AnyBulkWriteOperation<MoInventoryAuditDocument>
				return [...acc, operator]
			}

			const bulkWriteOperator = {
				updateOne: {
					filter: { mo_no: curr.mo_no, year_month: yearMonth },
					update: {
						$setOnInsert: {
							mo_no: curr.mo_no,
							year_month: yearMonth,
							inventory_closure_status: 'pending',
							...setOnInsertExpression
						},
						$set: {
							storage_locations:
								storageLocations.find(({ mo_no }) => mo_no === curr.mo_no)?.storage_locations ?? []
						},
						$inc: { ...incrementExpression, revision: 1 }
					},
					upsert: true
				}
			} satisfies AnyBulkWriteOperation<MoInventoryAuditDocument>

			return [...acc, bulkWriteOperator]
		}, [])

		if (monthlyInventoryBulkWriteOperator.length > 0)
			await this.moInventoryAuditModel.bulkWrite(monthlyInventoryBulkWriteOperator, {
				session: this.txHost.tx,
				writeConcern: { w: 'majority' },
				ordered: true,
				timestamps: true
			})
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION)
	public async saveSupplementalQty(
		filterQuery: {
			mo_no: string
			year_month: string
		},
		update: Record<
			`size_ledger.${string}.supplemental_stocked_in_qty` | `size_ledger.${string}.supplemental_shipped_out_qty`,
			number
		>,
		updatedBy: Types.ObjectId
	): Promise<void> {
		await guardInventoryAuditWrites(
			this.writeGuardModel,
			this.txHost.tx,
			[filterQuery.year_month],
			[filterQuery.mo_no]
		)
		const session = this.txHost.tx
		const now = inventoryClosureNow()
		if (
			filterQuery.year_month < format(now, 'yyyy-MM') &&
			!getInventoryClosureSchedule(filterQuery.year_month, now).manualCheckout
		)
			throw new ConflictException('Inventory audit is no longer editable')
		const state = await this.controlModel.findOne({ _id: 'checkout' }).session(session).lean().exec()
		const inRollback =
			state?.rollback_month &&
			filterQuery.year_month === format(addMonths(new Date(`${state.rollback_month}-01T00:00:00`), 1), 'yyyy-MM')
		const parsedUpdates = Object.entries(update).map(([path, value]) => ({ ...parseSizeLedgerPath(path), value }))
		const snapshot = inRollback
			? await this.snapshotModel
					.findOne({ rollback_month: state.rollback_month, mo_no: filterQuery.mo_no })
					.session(session)
					.lean<RollbackAuditRecord | null>()
					.exec()
			: null
		const upsert = !!snapshot
		const isInsert = { $eq: [{ $type: '$_id' }, 'missing'] }
		const initialLedger = Object.fromEntries(
			Object.entries(snapshot?.size_ledger ?? {}).map(([size, value]) => [
				size,
				{
					...value,
					beginning_inventory_qty: 0,
					stocked_in_qty: 0,
					shipped_out_qty: 0,
					supplemental_stocked_in_qty: 0,
					supplemental_shipped_out_qty: 0
				}
			])
		)
		let ledger: string | Record<string, unknown> = {
			$cond: [isInsert, { $literal: initialLedger }, { $ifNull: ['$size_ledger', {}] }]
		}
		let editFields: string | Record<string, unknown> = '$supplemental_edit_fields'
		for (const { size, field, value } of parsedUpdates) {
			ledger = setLiteralField(ledger, size, (previous) => ({
				$mergeObjects: [{ $ifNull: [previous, {}] }, { $literal: { [field]: value } }]
			}))
			if (inRollback)
				editFields = setLiteralField(editFields, size, (previous) => ({
					$mergeObjects: [{ $ifNull: [previous, {}] }, { $literal: { [field]: true } }]
				}))
		}
		const result = await this.moInventoryAuditModel
			.updateOne(
				{ ...filterQuery, inventory_closure_status: 'pending' },
				[
					{
						$set: {
							size_ledger: ledger,
							updated_by: { $literal: updatedBy },
							revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] },
							...(inRollback && { supplemental_edit_fields: editFields }),
							...(upsert && {
								inventory_closure_status: { $cond: [isInsert, 'pending', '$inventory_closure_status'] },
								storage_locations: {
									$cond: [isInsert, { $literal: snapshot.storage_locations ?? [] }, '$storage_locations']
								}
							})
						}
					}
				],
				{ upsert }
			)
			.session(session)
			.exec()
		if (result.matchedCount + result.upsertedCount !== 1)
			throw new ConflictException('Inventory audit is not editable')
	}

	public async getCheckoutSources(
		month: string,
		nextMonth: string,
		mos: string[]
	): Promise<Pick<CheckoutInventorySources, 'orders' | 'dailyStock' | 'previousShipping' | 'currentShipping'>> {
		const session = this.txHost.tx
		const orders = await this.manufacturingOrderModel
			.find({ mo_no: { $in: mos } }, { mo_no: 1, order_qty: 1, size_ledger: 1 })
			.session(session)
			.lean<CheckoutInventorySources['orders']>()
			.exec()
		const dailyStock = await this.dailyMoInventoryLedgerModel
			.find(
				{ mo_no: { $in: mos }, $expr: { $eq: [{ $substrBytes: ['$date', 0, 7] }, nextMonth] } },
				{ mo_no: 1, size_ledger: 1 }
			)
			.session(session)
			.lean<CheckoutInventorySources['dailyStock']>()
			.exec()
		const shipping = await this.dailyPoShippingProgressModel
			.aggregate<CheckoutShippingRecord & { date: string }>([
				{ $match: { $expr: { $in: [{ $substrBytes: ['$date', 0, 7] }, [month, nextMonth]] } } },
				{
					$project: {
						date: 1,
						shipping_progress: {
							$arrayToObject: {
								$filter: {
									input: { $objectToArray: { $ifNull: ['$shipping_progress', {}] } },
									as: 'entry',
									cond: { $in: ['$$entry.k', { $literal: mos }] }
								}
							}
						}
					}
				}
			])
			.session(session)
			.exec()
		return {
			orders,
			dailyStock,
			previousShipping: shipping.filter((record) => record.date.slice(0, 7) === month),
			currentShipping: shipping.filter((record) => record.date.slice(0, 7) === nextMonth)
		}
	}

	public async getRollbackSnapshots(month: string): Promise<CheckoutInventoryRecord[]> {
		return this.snapshotModel
			.find({ rollback_month: month })
			.session(this.txHost.tx)
			.lean<RollbackAuditRecord[]>()
			.exec()
	}

	public async persistCheckout(
		month: string,
		nextMonth: string,
		records: CheckoutInventoryRecord[],
		rollback: boolean
	): Promise<void> {
		const session = this.txHost.tx
		for (const record of records) {
			const fields = omit(record, [
				'_id',
				'rollback_month',
				'checked_out_at',
				'revision',
				'supplemental_edit_fields'
			])
			// Mongoose casts size_ledger through a strict nested schema and drops unknown fields.
			await this.moInventoryAuditModel.collection.updateOne(
				{ mo_no: fields.mo_no, year_month: nextMonth },
				{
					$set: { ...fields, year_month: nextMonth, inventory_closure_status: 'pending' },
					$unset: { supplemental_edit_fields: '' },
					$inc: { revision: 1 }
				},
				{ session, upsert: true }
			)
		}
		await this.moInventoryAuditModel.updateMany(
			{ year_month: month, inventory_closure_status: 'pending' },
			{
				$set: { inventory_closure_status: 'completed', checked_out_at: inventoryClosureNow() },
				$inc: { revision: 1 }
			},
			{ session, timestamps: false }
		)
		if (rollback) {
			await this.snapshotModel.deleteMany({ rollback_month: month }, { session })
			await this.controlModel.updateOne({ _id: 'checkout' }, { $unset: { rollback_month: '' } }, { session })
		}
	}
}
