import { InjectTransactionHost, Propagation, Transactional, TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { ConflictException, Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { addMonths, format, subMonths } from 'date-fns'
import { Workbook } from 'exceljs'
import omit from 'lodash/omit'
import { AnyBulkWriteOperation, mongo, Types, type ClientSession } from 'mongoose'
import { I18nContext, I18nService } from 'nestjs-i18n'
import { randomUUID } from 'node:crypto'

import { ExcelColorPalette } from '@common/constants/excel-color-palette'
import { applyCommonStyles, autoFitColumns, type AutoFitColumnOptions } from '@common/helpers'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { IPendingInventoryFluctuation } from '@modules/finished-goods/application/ports/inventory-ledger.repository.port'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { IInventoryAuditRepository } from '@modules/inventory/application/ports/inventory-audit.repository.port'
import { InventoryClosureStatus } from '@modules/inventory/domain/constants'
import {
	getInventoryClosureSchedule,
	inventoryClosureNow
} from '@modules/inventory/domain/models/inventory-closure-schedule'
import { ManufacturingOrder, ManufacturingOrderModel } from '@modules/order/schemas/manufacturing-order.schema'
import { IInventoryReportResponse } from '../../../../application/interfaces'
import { InventoryAuditCheckoutPipelineBuilder } from '../builders/inventory-audit-checkout-pipeline.builder'
import { MoInventoryAudit, MoInventoryAuditDocument, MoInventoryAuditModel } from '../schemas/inventory-audit.schema'
import { InventoryAuditSize, mergeRollbackInventory } from './inventory-audit-rollback-merge'
import { guardInventoryAuditWrites } from './inventory-audit-write-guard'

interface RollbackAuditRecord {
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

interface InventoryClosureLock {
	_id: string
	owner?: string
	expires_at?: Date
	fenced_at?: Date
}

@Injectable()
export class InventoryAuditRepository implements IInventoryAuditRepository {
	constructor(
		@InjectTransactionHost(DATA_WAREHOUSE_CONNECTION)
		private readonly txHost: TransactionHost<TransactionalAdapterMongoose>,
		@InjectModel(MoInventoryAudit.name, DATA_WAREHOUSE_CONNECTION)
		private readonly moInventoryAuditModel: MoInventoryAuditModel,
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly manufacturingOrderModel: ManufacturingOrderModel,
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel,
		private readonly i18nService: I18nService
	) {}

	public async getMonthlyInventoryAudit(
		month: string,
		manufacturingOrders: Array<string> = []
	): Promise<IInventoryReportResponse> {
		let isPlaceholder = false
		const currentYearMonth = format(inventoryClosureNow(), 'yyyy-MM')
		const allYearMonths = await this.moInventoryAuditModel.findOne(
			{},
			{ _id: 0, year_month: 1 },
			{ sort: { year_month: -1 }, lean: true }
		)
		const latestYearMonth = allYearMonths?.year_month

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
			const state = await this.moInventoryAuditModel.db
				.collection<{ _id: string; rollback_month?: string }>('inventory_audit_control')
				.findOne({ _id: 'checkout' })
			if (state?.rollback_month) {
				const snapshots = await this.moInventoryAuditModel.db
					.collection('inventory_audit_rollback_snapshot')
					.find<(typeof data)[number]>({
						rollback_month: state.rollback_month,
						...(manufacturingOrders.length > 0 && { mo_no: { $in: manufacturingOrders } })
					})
					.toArray()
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

		if (data.length === 0 && month === currentYearMonth) {
			isPlaceholder = true
			data = await this.moInventoryAuditModel
				.find({
					year_month: latestYearMonth,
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
				}
			})
			.filter(
				(item) =>
					item.beginning_inventory_qty !== 0 ||
					item.total_stocked_in_qty !== 0 ||
					item.total_stocked_in_qty !== 0 ||
					item.total_supplemental_qty !== 0 ||
					item.final_inventory_qty !== 0
			)

		let canRollback = !isPlaceholder && (await this.canRollbackCheckout(month, inventoryClosureNow()))
		if (canRollback) {
			const activeLock = await this.moInventoryAuditModel.db
				.collection<InventoryClosureLock>('inventory_audit_operation_lock')
				.findOne({ _id: 'checkout', owner: { $exists: true }, expires_at: { $gt: new Date() } })
			canRollback = activeLock === null
		}
		return { values: mappedData, isPlaceholder, canRollback }
	}

	private async canRollbackCheckout(month: string, now: Date, session?: ClientSession): Promise<boolean> {
		if (!getInventoryClosureSchedule(month, now).rollback) return false
		const audit = await this.moInventoryAuditModel.collection.findOne({ year_month: month }, { session })
		const checkedOutAt = audit?.checked_out_at
		if (audit?.inventory_closure_status !== 'completed' || !(checkedOutAt instanceof Date)) return false
		return (
			(await this.moInventoryAuditModel.collection.countDocuments(
				{
					year_month: month,
					$or: [{ inventory_closure_status: { $ne: 'completed' } }, { checked_out_at: { $ne: checkedOutAt } }]
				},
				{ session }
			)) === 0
		)
	}

	public async getInventoryAuditClosureStatus(month: string): Promise<InventoryClosureStatus[]> {
		const statuses = await this.moInventoryAuditModel
			.distinct('inventory_closure_status', { year_month: month })
			.exec()
		return statuses as InventoryClosureStatus[]
	}

	public async runScheduledCheckout(): Promise<void> {
		while (true) {
			const now = inventoryClosureNow()
			const previousMonth = format(subMonths(now, 1), 'yyyy-MM')
			const oldest = await this.moInventoryAuditModel.collection.findOne(
				{ inventory_closure_status: InventoryClosureStatus.PENDING, year_month: { $lte: previousMonth } },
				{ sort: { year_month: 1 }, projection: { year_month: 1 } }
			)
			if (!oldest) return
			const month = oldest.year_month
			const schedule = getInventoryClosureSchedule(month, now)
			if (!schedule.automaticCheckout) return
			const state = await this.moInventoryAuditModel.db
				.collection<{ _id: string; rollback_month?: string }>('inventory_audit_control')
				.findOne({ _id: 'checkout' })
			if (schedule.rollback && state?.rollback_month === month) return
			await this.checkoutInventoryAudit(month, 'automatic')
		}
	}

	private async withClosureLock<T>(callback: (owner: string) => Promise<T>): Promise<T> {
		const locks = this.moInventoryAuditModel.db.collection<InventoryClosureLock>('inventory_audit_operation_lock')
		const owner = randomUUID()
		const now = new Date()
		try {
			await locks.updateOne(
				{ _id: 'checkout', $or: [{ owner: { $exists: false } }, { expires_at: { $lte: now } }] },
				{ $set: { owner, expires_at: new Date(now.getTime() + 300_000) } },
				{ upsert: true }
			)
		} catch (error) {
			if (error instanceof mongo.MongoServerError && error.code === 11000)
				throw new ConflictException('Another checkout or rollback is in progress')
			throw error
		}
		try {
			return await callback(owner)
		} finally {
			await locks.updateOne({ _id: 'checkout', owner }, { $unset: { owner: '', expires_at: '' } })
		}
	}

	private async fenceClosureLock(owner: string, session: ClientSession): Promise<void> {
		const locks = this.moInventoryAuditModel.db.collection<InventoryClosureLock>('inventory_audit_operation_lock')
		const now = new Date()
		const result = await locks.updateOne(
			{ _id: 'checkout', owner, expires_at: { $gt: now } },
			{ $set: { fenced_at: now } },
			{ session }
		)
		if (result.matchedCount !== 1) throw new ConflictException('Checkout or rollback lock expired')
	}

	public async rollbackCheckoutInventoryAudit(month: string): Promise<void> {
		await this.withClosureLock((owner) => this.rollbackCheckoutInTransaction(month, owner))
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION, Propagation.RequiresNew)
	private async rollbackCheckoutInTransaction(month: string, owner: string): Promise<void> {
		const now = inventoryClosureNow()
		if (!getInventoryClosureSchedule(month, now).rollback) throw new ConflictException('Rollback is not available')

		const session = this.txHost.tx
		const control = this.moInventoryAuditModel.db.collection<{
			_id: string
			revision: number
			rollback_month?: string
		}>('inventory_audit_control')
		await control.updateOne({ _id: 'checkout' }, { $inc: { revision: 1 } }, { upsert: true, session })
		await guardInventoryAuditWrites(this.moInventoryAuditModel.db, session, [month, format(now, 'yyyy-MM')])

		if (!(await this.canRollbackCheckout(month, inventoryClosureNow(), session)))
			throw new ConflictException('Checkout is not eligible for rollback')

		const currentMonth = format(now, 'yyyy-MM')
		const snapshot = await this.moInventoryAuditModel.collection
			.find({ year_month: currentMonth }, { session })
			.toArray()
		if (snapshot.length > 0)
			await this.moInventoryAuditModel.db.collection('inventory_audit_rollback_snapshot').insertMany(
				snapshot.map((record) => ({ ...record, rollback_month: month })),
				{ session }
			)
		await this.moInventoryAuditModel.collection.deleteMany({ year_month: currentMonth }, { session })
		await this.moInventoryAuditModel.collection.updateMany(
			{ year_month: month, inventory_closure_status: 'completed' },
			{ $set: { inventory_closure_status: 'pending' }, $unset: { checked_out_at: '' }, $inc: { revision: 1 } },
			{ session }
		)
		await control.updateOne({ _id: 'checkout' }, { $set: { rollback_month: month } }, { session })
		await this.fenceClosureLock(owner, session)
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
			this.moInventoryAuditModel.db,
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
			this.moInventoryAuditModel.db,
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
		const state = await this.moInventoryAuditModel.db
			.collection<{ _id: string; rollback_month?: string }>('inventory_audit_control')
			.findOne({ _id: 'checkout' }, { session })
		const inRollback =
			state?.rollback_month &&
			filterQuery.year_month === format(addMonths(new Date(`${state.rollback_month}-01T00:00:00`), 1), 'yyyy-MM')
		const set: Record<string, number | boolean | Types.ObjectId> = { ...update, updated_by: updatedBy }
		const setOnInsert: Record<string, unknown> = {
			mo_no: filterQuery.mo_no,
			year_month: filterQuery.year_month,
			inventory_closure_status: 'pending'
		}
		let upsert = false
		if (inRollback) {
			for (const key of Object.keys(update)) {
				const [, size, field] = key.split('.')
				set[`supplemental_edit_fields.${size}.${field}`] = true
			}
			const snapshot = await this.moInventoryAuditModel.db
				.collection<RollbackAuditRecord>('inventory_audit_rollback_snapshot')
				.findOne({ rollback_month: state.rollback_month, mo_no: filterQuery.mo_no }, { session })
			if (snapshot) {
				upsert = true
				setOnInsert.storage_locations = snapshot.storage_locations ?? []
				for (const [size, ledger] of Object.entries(snapshot.size_ledger)) {
					const defaults = {
						...ledger,
						beginning_inventory_qty: 0,
						stocked_in_qty: 0,
						shipped_out_qty: 0,
						supplemental_stocked_in_qty: 0,
						supplemental_shipped_out_qty: 0
					}
					for (const [field, value] of Object.entries(defaults)) {
						const key = `size_ledger.${size}.${field}`
						if (!(key in update)) setOnInsert[key] = value
					}
				}
			}
		}
		const result = await this.moInventoryAuditModel
			.updateOne(
				{ ...filterQuery, inventory_closure_status: 'pending' },
				{ $set: set, ...(upsert && { $setOnInsert: setOnInsert }), $inc: { revision: 1 } },
				{ upsert }
			)
			.session(session)
			.exec()
		if (result.matchedCount + result.upsertedCount !== 1)
			throw new ConflictException('Inventory audit is not editable')
	}

	public async checkoutInventoryAudit(month: string, mode: 'manual' | 'automatic' = 'manual'): Promise<any[]> {
		return await this.withClosureLock((owner) => this.checkoutInTransaction(month, mode, owner))
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION, Propagation.RequiresNew)
	private async checkoutInTransaction(month: string, mode: 'manual' | 'automatic', owner: string): Promise<any[]> {
		const now = inventoryClosureNow()
		if (!getInventoryClosureSchedule(month, now)[mode === 'manual' ? 'manualCheckout' : 'automaticCheckout'])
			throw new ConflictException('Checkout is not available')
		const nextMonth = format(addMonths(new Date(`${month}-01T00:00:00`), 1), 'yyyy-MM')
		const session = this.txHost.tx
		const control = this.moInventoryAuditModel.db.collection<{
			_id: string
			revision: number
			rollback_month?: string
		}>('inventory_audit_control')
		await control.updateOne({ _id: 'checkout' }, { $inc: { revision: 1 } }, { upsert: true, session })
		await guardInventoryAuditWrites(this.moInventoryAuditModel.db, session, [month, nextMonth])
		const state = await control.findOne({ _id: 'checkout' }, { session })
		const effectiveNow = inventoryClosureNow()
		const schedule = getInventoryClosureSchedule(month, effectiveNow)
		if (!schedule[mode === 'manual' ? 'manualCheckout' : 'automaticCheckout'])
			throw new ConflictException('Checkout is not available')
		if (
			state?.rollback_month &&
			state.rollback_month !== month &&
			!(mode === 'automatic' && month < state.rollback_month)
		)
			throw new ConflictException('An earlier inventory rollback must be resolved')
		if (mode === 'manual' && schedule.rollback && state?.rollback_month !== month)
			throw new ConflictException('Manual checkout is only available after rollback on day two')
		if (mode === 'automatic' && schedule.rollback && state?.rollback_month === month) return []
		if (
			await this.moInventoryAuditModel.collection.findOne(
				{ year_month: { $lt: month }, inventory_closure_status: InventoryClosureStatus.PENDING },
				{ session, projection: { _id: 1 } }
			)
		)
			throw new ConflictException('An earlier inventory month must be checked out first')
		const previous = await this.moInventoryAuditModel.collection.find({ year_month: month }, { session }).toArray()
		if (
			mode === 'automatic' &&
			(previous.length === 0 || previous.every((record) => record.inventory_closure_status === 'completed'))
		)
			return []
		if (previous.length === 0 || previous.some((record) => record.inventory_closure_status !== 'pending'))
			throw new ConflictException('Inventory is not eligible for checkout')

		const nextRecords = await this.moInventoryAuditModel.collection
			.find<RollbackAuditRecord>({ year_month: nextMonth }, { session })
			.toArray()
		if (nextRecords.some((record) => record.inventory_closure_status === 'completed'))
			throw new ConflictException(`Cannot checkout ${month}: ${nextMonth} is already completed`)
		const pipeline = InventoryAuditCheckoutPipelineBuilder.build({
			checkoutMonth: month,
			nextMonth,
			mergeOutput: false,
			includeCompletedOrders: mode === 'automatic' || state?.rollback_month === month
		})
		const generated = await this.moInventoryAuditModel
			.aggregate<RollbackAuditRecord>(pipeline)
			.session(session)
			.exec()
		let records: RollbackAuditRecord[]
		const snapshots = this.moInventoryAuditModel.db.collection<RollbackAuditRecord>(
			'inventory_audit_rollback_snapshot'
		)
		if (state?.rollback_month === month) {
			const saved = await snapshots.find({ rollback_month: month }, { session }).toArray()
			const generatedByMo = new Map(generated.map((item) => [item.mo_no, item]))
			const savedByMo = new Map(saved.map((item) => [item.mo_no, item]))
			const liveByMo = new Map(nextRecords.map((item) => [item.mo_no, item]))
			const mos = new Set([...generatedByMo.keys(), ...savedByMo.keys(), ...liveByMo.keys()])
			records = [...mos].map((mo) => {
				const base = generatedByMo.get(mo)
				const old = savedByMo.get(mo)
				const current = liveByMo.get(mo)
				const reference = base ?? current ?? old
				if (!reference) throw new Error('Missing inventory audit record')
				const sizes = new Set([
					...Object.keys(base?.size_ledger ?? {}),
					...Object.keys(old?.size_ledger ?? {}),
					...Object.keys(current?.size_ledger ?? {})
				])
				const sizeLedger: Record<string, InventoryAuditSize> = {}
				for (const size of sizes) {
					const calculated = base?.size_ledger[size]
					const savedSize = old?.size_ledger[size]
					const currentSize = current?.size_ledger[size]
					const example = calculated ?? savedSize ?? currentSize
					if (!example) throw new Error('Missing inventory audit size')
					if (!savedSize && !currentSize) {
						sizeLedger[size] = example
						continue
					}
					const zero = {
						...example,
						stocked_in_qty: 0,
						shipped_out_qty: 0,
						supplemental_stocked_in_qty: 0,
						supplemental_shipped_out_qty: 0
					}
					sizeLedger[size] = mergeRollbackInventory(
						calculated ?? savedSize ?? example,
						savedSize ?? zero,
						currentSize ?? zero,
						current?.supplemental_edit_fields?.[size] ?? {}
					)
				}
				return {
					...reference,
					...base,
					...old,
					...current,
					year_month: nextMonth,
					inventory_closure_status: 'pending',
					size_ledger: sizeLedger
				}
			})
		} else {
			const liveByMo = new Map(nextRecords.map((item) => [item.mo_no, item]))
			records = generated.map((base) => {
				const live = liveByMo.get(base.mo_no)
				if (!live) return base
				const sizeLedger = { ...base.size_ledger, ...live.size_ledger }
				for (const [size, calculated] of Object.entries(base.size_ledger)) {
					const existing = live.size_ledger[size]
					if (existing)
						sizeLedger[size] = { ...existing, beginning_inventory_qty: calculated.beginning_inventory_qty }
				}
				return { ...base, ...live, size_ledger: sizeLedger }
			})
		}

		for (const record of records) {
			const fields = omit(record, [
				'_id',
				'rollback_month',
				'checked_out_at',
				'revision',
				'supplemental_edit_fields'
			])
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
		await this.moInventoryAuditModel.collection.updateMany(
			{ year_month: month, inventory_closure_status: 'pending' },
			{
				$set: { inventory_closure_status: 'completed', checked_out_at: inventoryClosureNow() },
				$inc: { revision: 1 }
			},
			{ session }
		)
		if (state?.rollback_month === month) {
			await snapshots.deleteMany({ rollback_month: month }, { session })
			await control.updateOne({ _id: 'checkout' }, { $unset: { rollback_month: '' } }, { session })
		}
		await this.fenceClosureLock(owner, session)
		return []
	}

	// #region Inventory report Excel
	public async exportExcelInventoryAudit(month: string, factoryCode: string, commandNumbers: string[]) {
		const currentLanguage = I18nContext.current()?.lang
		const workbook = new Workbook()
		const worksheet = workbook.addWorksheet(
			this.i18nService.t(`factory.${factoryCode}`, { lang: currentLanguage }) +
				' - ' +
				format(new Date(month), 'yyyy-MM')
		)

		worksheet.columns = [
			{
				header: this.i18nService.t('erp.fields.mo_no', { lang: currentLanguage }),
				key: 'mo_no'
			},
			{
				header: 'PO',
				key: 'po'
			},
			{
				header: this.i18nService.t('erp.fields.shoestyle_codefactory', { lang: currentLanguage }),
				key: 'factory_shoes_style'
			},
			{
				header: this.i18nService.t('erp.fields.color_sn', { lang: currentLanguage }),
				key: 'color_sn'
			},
			{
				header: this.i18nService.t('warehouse.fields.storage_name', { lang: currentLanguage }),
				key: 'storage'
			},
			{
				header: this.i18nService.t('erp.fields.order_qty', { lang: currentLanguage }),
				key: 'order_qty'
			},
			{
				header: this.i18nService.t('erp.fields.total_init_qty', { lang: currentLanguage }),
				key: 'init_inv_qty'
			},
			{
				header: this.i18nService.t('erp.fields.inbound_qty', { lang: currentLanguage }),
				key: 'stocked_in_qty'
			},
			{
				header: this.i18nService.t('erp.fields.outbound_qty', { lang: currentLanguage }),
				key: 'shipped_out_qty'
			},
			{
				header: this.i18nService.t('erp.fields.actual_inventory_qty', { lang: currentLanguage }),
				key: 'supplemental_qty'
			},
			{
				header: this.i18nService.t('erp.fields.final_inventory_qty', { lang: currentLanguage }),
				key: 'final_inv_qty'
			}
		].map((item) => ({ ...item, alignment: { vertical: 'middle', horizontal: 'center' } }))

		const { values: data } = await this.getMonthlyInventoryAudit(format(new Date(month), 'yyyy-MM'), commandNumbers)

		// * Add data to worksheet
		const filteredData = data.filter(
			(item) =>
				(item.beginning_inventory_qty > 0 ||
					item.total_stocked_in_qty > 0 ||
					item.total_shipped_out_qty > 0 ||
					item.total_supplemental_qty > 0 ||
					item.final_inventory_qty > 0) &&
				(Array.isArray(commandNumbers) && commandNumbers.length > 0 ? commandNumbers.includes(item.mo_no) : true)
		)
		for (const record of filteredData) {
			const row = worksheet.addRow(record)
			row.height = 30
			for (let i = 1; i <= worksheet.columns.length; i++) {
				row.getCell(i).fill = {
					type: 'pattern',
					pattern: 'solid',
					fgColor: { argb: ExcelColorPalette.BG_LIGHT_BLUE }
				}
			}
			for (const subRecord of record.size_ledger) {
				const subRow = worksheet.addRow([])
				subRow.getCell(5).value = subRecord.size_numcode + '#'
				subRow.getCell(5).fill = {
					type: 'pattern',
					pattern: 'solid',
					fgColor: { argb: ExcelColorPalette.BG_LIGHT_YELLOW }
				}
				subRow.getCell(5).font = { bold: true }
				subRow.getCell(6).value = subRecord.order_qty
				subRow.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
				subRow.getCell(7).value = subRecord.beginning_inventory_qty
				subRow.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
				subRow.getCell(8).value = subRecord.stocked_in_qty
				subRow.getCell(8).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
				subRow.getCell(9).value = subRecord.shipped_out_qty
				subRow.getCell(9).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
				subRow.getCell(10).value = subRecord.supplemental_stocked_in_qty - subRecord.supplemental_shipped_out_qty
				subRow.getCell(10).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
				subRow.getCell(11).value = subRecord.final_inventory_qty
				subRow.getCell(11).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
			}
		}

		// * Auto-fit columns
		autoFitColumns.call(worksheet, { minWidth: 16, excludeColumns: ['po', 'storage'] } satisfies AutoFitColumnOptions)

		// * Add header title
		worksheet.insertRow(1, null)
		worksheet.mergeCells('A1:K1')
		worksheet.getRow(1).font = { size: 14, bold: true }
		worksheet.getRow(1).height = 30
		worksheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center' }
		worksheet.getRow(2).font = { bold: true }
		worksheet.getRow(2).height = 30
		worksheet.getRow(2).alignment = { vertical: 'middle', horizontal: 'center' }

		worksheet.getCell('A1').fill = {
			type: 'pattern',
			pattern: 'solid',
			fgColor: { argb: ExcelColorPalette.BG_LIGHT_NEUTRAL }
		}
		worksheet.getCell('A1').alignment = { vertical: 'middle', horizontal: 'center' }
		worksheet.getCell('A1').value = this.i18nService.t('inoutbound.titles.file_monthly_inventory_report', {
			args: {
				factory: this.i18nService.t(`factory.${factoryCode}`, { lang: currentLanguage }),
				month: format(new Date(month), 'yyyy-MM')
			},
			lang: currentLanguage
		})

		// * Auto filter
		worksheet.autoFilter = `A2:D${2 + filteredData.length}`

		// * Freeze header row
		worksheet.views = [{ state: 'frozen', xSplit: 0, ySplit: 2 }]

		// * Cell styles
		worksheet.eachRow({ includeEmpty: false }, (row) => {
			row.alignment = { ...row.alignment, vertical: 'middle' }
			row.eachCell({ includeEmpty: true }, (cell) => {
				cell.font = { ...cell.font, name: 'Calibri', family: 1 }
				cell.border = {
					top: { style: 'thin', color: { argb: ExcelColorPalette.BORDER } },
					left: { style: 'thin', color: { argb: ExcelColorPalette.BORDER } },
					bottom: { style: 'thin', color: { argb: ExcelColorPalette.BORDER } },
					right: { style: 'thin', color: { argb: ExcelColorPalette.BORDER } }
				}
			})
		})

		// * Cell styles
		applyCommonStyles.call(worksheet)

		return await workbook.xlsx.writeBuffer()
	}
}
