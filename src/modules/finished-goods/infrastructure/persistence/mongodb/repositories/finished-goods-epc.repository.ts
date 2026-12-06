import { FALLBACK_VALUE } from '@common/constants'
import { MongoQueryBuilder } from '@common/helpers/mongo-query-builder'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { IDepartment } from '@modules/department/department.repository.interface'
import { IFinishedGoodsEpcRepository } from '@modules/finished-goods/application/ports/finished-goods-epc.repository.port'
import { GetScanningEpcsBySizeQuery } from '@modules/finished-goods/application/queries/get-scanning-epcs-by-size/get-scanning-epcs-by-size.query'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { ExcessInboundOrderException } from '@modules/finished-goods/domain/exceptions/excess-order.exception'
import { StockFlow, UpsertEpcsMatchData } from '@modules/finished-goods/domain/types'
import { ElectronicProductCode } from '@modules/finished-goods/domain/value-objects/epc.vo'
import {
	MoInventoryAudit,
	MoInventoryAuditModel
} from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema'
import { ManufacturingOrder, ManufacturingOrderModel } from '@modules/order/schemas/manufacturing-order.schema'
import { IStorageLocation } from '@modules/warehouse/domain/interfaces/storage-location.interface'
import { InjectTransactionHost, Transactional, TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { Cache, CACHE_MANAGER } from '@nestjs/cache-manager'
import { Inject, Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { format } from 'date-fns'
import {
	type FilterQuery,
	mongo,
	type MongooseBulkWriteOptions,
	type PipelineStage,
	UpdateQuery,
	UpdateWithAggregationPipeline
} from 'mongoose'
import { FinishedGoodsEpcMatch, FinishedGoodsEpcMatchModel } from '../schemas/epc-match.schema'
import { FinishedGoodsEpc, FinishedGoodsEpcDocument, FinishedGoodsEpcModel } from '../schemas/finished-goods-epc.schema'

@Injectable()
export class FinishedGoodsEpcRepository implements IFinishedGoodsEpcRepository {
	constructor(
		@InjectTransactionHost(DATA_WAREHOUSE_CONNECTION)
		private readonly txHost: TransactionHost<TransactionalAdapterMongoose>,
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel,
		@InjectModel(FinishedGoodsEpcMatch.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcMatchModel: FinishedGoodsEpcMatchModel,
		@Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly manufacturingOrderModel: ManufacturingOrderModel,
		@InjectModel(MoInventoryAudit.name, DATA_WAREHOUSE_CONNECTION)
		private readonly moInventoryAuditModel: MoInventoryAuditModel
	) {}

	public async getEpcsInformation(epcs: Array<string>): Promise<
		Array<{
			epc: string
			mo_no: string
			factory_shoes_style: string
			color_sn: string
			size_numcode: string
			factory_code_produce: string
		}>
	> {
		const data = await this.finishedGoodsEpcMatchModel
			.find(
				{ epc: { $in: epcs } },
				{ epc: 1, mo_no: 1, factory_code_produce: 1, factory_shoes_style: 1, color_sn: 1, size_numcode: 1 }
			)
			.lean(true)

		const dataByEpc = new Map(data.map((item) => [item.epc, item]))

		return epcs.map((epc) => {
			const matched = dataByEpc.get(epc)

			return (
				matched ?? {
					epc,
					factory_code_produce: FALLBACK_VALUE,
					mo_no: FALLBACK_VALUE,
					factory_shoes_style: FALLBACK_VALUE,
					color_sn: FALLBACK_VALUE,
					size_numcode: FALLBACK_VALUE
				}
			)
		})
	}

	public async getEligibleStockInEpcs(
		deviceSerialNumber: string,
		manufacturingOrder: string,
		assemblyLine: IDepartment,
		storageLocation: IStorageLocation
	): Promise<Array<ElectronicProductCode>> {
		const eligibleStockInEpcs = await this.finishedGoodsEpcModel
			.find({
				scannable: true,
				mo_no: manufacturingOrder,
				inbound_device_sn: deviceSerialNumber,
				previous_status: { $nin: [FinishedGoodsEpcStatus.IN_STOCK, FinishedGoodsEpcStatus.SHIPPED] },
				status: FinishedGoodsEpcStatus.SCANNING
			})
			.read('primary' satisfies mongo.ReadPreferenceMode)

		return ElectronicProductCode.createFactory(
			eligibleStockInEpcs.map((item) => ({
				sku: item.epc,
				attributes: {
					scannable: item.scannable,
					mo_no: manufacturingOrder,
					factory_shoes_style: item.factory_shoes_style,
					color_sn: item.color_sn,
					size_numcode: item.size_numcode,
					factory_code_produce: item.factory_code_produce,
					assembly_line: assemblyLine,
					storage_location: storageLocation,
					po: undefined
				}
			}))
		)
	}

	public async getEligibleRecallEpcs(
		manufacturingOrder: string,
		deviceSerialNumber: string
	): Promise<Array<ElectronicProductCode>> {
		const eligibleRecallEpcs = await this.finishedGoodsEpcModel
			.find({
				scannable: true,
				mo_no: manufacturingOrder,
				inbound_device_sn: deviceSerialNumber,
				previous_status: FinishedGoodsEpcStatus.IN_STOCK,
				status: FinishedGoodsEpcStatus.SCANNING
			})
			.read('primary' satisfies mongo.ReadPreferenceMode)

		return ElectronicProductCode.createFactory(
			eligibleRecallEpcs.map((item) => ({
				sku: item.epc,
				attributes: {
					scannable: item.scannable,
					mo_no: manufacturingOrder,
					factory_shoes_style: item.factory_shoes_style,
					color_sn: item.color_sn,
					size_numcode: item.size_numcode,
					factory_code_produce: item.factory_code_produce,
					storage_location: undefined,
					po: undefined
				}
			}))
		)
	}

	public async getEligibleStockOutEpcs(
		purchaseOrder: string,
		manufacturingOrders: string | Array<string>,
		outboundSizeQuantities?: Array<{ size_numcode: string; qty: number }>
	): Promise<ElectronicProductCode[]> {
		const baseFilterQuery: FilterQuery<FinishedGoodsEpcDocument> = {
			scannable: true,
			previous_status: FinishedGoodsEpcStatus.IN_STOCK,
			status: FinishedGoodsEpcStatus.SCANNING,
			inbound_times: { $gte: 1 }
		}

		if (!Array.isArray(outboundSizeQuantities)) {
			const pendingOutboundEpcs = await this.finishedGoodsEpcModel
				.find({
					...baseFilterQuery,
					mo_no: {
						...(Array.isArray(manufacturingOrders)
							? { $in: manufacturingOrders }
							: typeof manufacturingOrders === 'string'
								? { $eq: manufacturingOrders }
								: {})
					}
				})
				.lean(true)

			return ElectronicProductCode.createFactory(
				pendingOutboundEpcs.map((item) => ({
					sku: item.epc,
					attributes: {
						mo_no: item.mo_no,
						factory_shoes_style: item.factory_shoes_style,
						color_sn: item.color_sn,
						size_numcode: item.size_numcode,
						factory_code_produce: item.factory_code_produce,
						po: purchaseOrder
					}
				}))
			)
		}

		const facetPipeline = outboundSizeQuantities.reduce<PipelineStage.Facet['$facet']>((acc, curr) => {
			return {
				...acc,
				[curr.size_numcode.replace('.', '')]: [
					{ $match: { ...baseFilterQuery, mo_no: manufacturingOrders, size_numcode: curr.size_numcode } },
					{
						$project: {
							_id: 0,
							epc: 1,
							mo_no: 1,
							po: 1,
							size_numcode: 1,
							station_no: 1,
							factory_code_produce: 1
						}
					},
					{ $limit: curr.qty }
				]
			}
		}, {})
		const aggregatedEpcData = await this.finishedGoodsEpcModel.aggregateWithDeleted([{ $facet: facetPipeline }])
		const extractedValues = Object.values<Partial<FinishedGoodsEpcDocument>[]>(aggregatedEpcData[0])
		const pendingOutboundEpcs = extractedValues.every((facetGroup) => Array.isArray(facetGroup))
			? extractedValues.flat()
			: []

		return ElectronicProductCode.createFactory(
			pendingOutboundEpcs.map((item) => ({
				sku: item.epc,
				attributes: {
					mo_no: item.mo_no,
					factory_shoes_style: item.factory_shoes_style,
					color_sn: item.color_sn,
					size_numcode: item.size_numcode,
					factory_code_produce: item.factory_code_produce,
					po: purchaseOrder
				}
			}))
		)
	}

	public async getPendingExchangeEpcs(query: {
		deviceSerialNumber: string
		manufacturingOrder: string
		previousStatus: Nullish<FinishedGoodsEpcStatus>
		sizeNumber: string
		quantity: number
	}): Promise<
		Array<{ epc: string; mo_no: string; factory_shoes_style: string; color_sn: string; size_numcode: string }>
	> {
		if (query.quantity === 0) return []

		const filterQuery = MongoQueryBuilder.from({
			scannable: true,
			deleted: false,
			mo_no: query.manufacturingOrder,
			size_numcode: query.sizeNumber,
			inbound_device_sn: query.deviceSerialNumber,
			status: FinishedGoodsEpcStatus.SCANNING,
			previous_status: query.previousStatus
		})
			.whereFieldsAreEqual('scannable', 'deleted', 'mo_no', 'size_numcode', 'inbound_device_sn', 'status')
			.when(!query.previousStatus, (builder) => builder.whereFieldIsNull('previous_status'))
			.when(Object.values(FinishedGoodsEpcStatus).includes(query.previousStatus), (builder) =>
				builder.whereEqual('previous_status', query.previousStatus)
			)
			.build()

		return await this.finishedGoodsEpcModel
			.find(filterQuery)
			.select('epc mo_no factory_shoes_style color_sn size_numcode')
			.limit(query.quantity)
			.lean(true)
	}

	public async getPendingExchangeMos(
		deviceSerialNumber: string,
		sourceMos: string[]
	): Promise<
		Array<{
			epcs: Array<string>
			mo_no: string
			factory_shoes_style: string
			color_sn: string
			sizes: Array<string>
			stocked_in_sizes: Array<{ size_numcode: string; qty: number }>
		}>
	> {
		const epcs = await this.finishedGoodsEpcModel
			.find(
				{
					inbound_device_sn: deviceSerialNumber,
					mo_no: { $in: sourceMos },
					scannable: true
				},
				{
					epc: 1,
					mo_no: 1,
					factory_shoes_style: 1,
					color_sn: 1,
					size_numcode: 1,
					status: 1,
					previous_status: 1,
					_id: 0
				}
			)
			.lean()

		const result = Object.entries(
			Object.groupBy(epcs, (item) => `${item.mo_no}/${item.factory_shoes_style}/${item.color_sn}`)
		).map(([aggregateAttributes, value]) => {
			const [mo_no, factory_shoes_style, color_sn] = aggregateAttributes.split('/')
			const stockedInSizes = new Map<string, number>()
			for (const item of value) {
				if (
					item.status === FinishedGoodsEpcStatus.SCANNING &&
					item.previous_status === FinishedGoodsEpcStatus.IN_STOCK
				)
					stockedInSizes.set(item.size_numcode, (stockedInSizes.get(item.size_numcode) ?? 0) + 1)
			}
			return {
				epcs: [...new Set(value.map((item) => item.epc))],
				mo_no,
				factory_shoes_style,
				color_sn,
				sizes: [...new Set(value.map((item) => item.size_numcode))].map((size_numcode) => size_numcode),
				stocked_in_sizes: [...stockedInSizes].map(([size_numcode, qty]) => ({ size_numcode, qty }))
			}
		})

		return result
	}

	public async getScanningEpcsBySize(query: GetScanningEpcsBySizeQuery): Promise<Array<{ epc: string }>> {
		const queryHint: Record<StockFlow, mongo.Hint> = {
			inbound: 'idx_inbound_active',
			outbound: 'idx_outbound_active'
		}

		const filterQuery: FilterQuery<FinishedGoodsEpcDocument> = {
			scannable: true,
			mo_no: query.manufacturingOrder,
			size_numcode: query.sizeNumber,
			status: FinishedGoodsEpcStatus.SCANNING
		}

		if (query.stockFlow === 'inbound' && query.inboundDeviceSerialNumber) {
			filterQuery.inbound_device_sn = { $eq: query.inboundDeviceSerialNumber }
			filterQuery.storage_location = { $eq: null }
		}

		if (query.stockFlow === 'outbound') {
			filterQuery.outbound_at = { $eq: null }
			filterQuery.po = { $eq: null }
		}

		return await this.finishedGoodsEpcModel
			.find(filterQuery, { _id: 0, epc: 1 }, { lean: true, limit: query.limit ?? 0 })
			.hint(queryHint[query.stockFlow])
	}

	public async resolveIneligibleRestockEpcs(deviceSerialNumber: string, manufacturingOrder: string) {
		await this.finishedGoodsEpcModel.updateMany(
			{
				scannable: true,
				inbound_device_sn: deviceSerialNumber,
				previous_status: FinishedGoodsEpcStatus.IN_STOCK,
				mo_no: manufacturingOrder
			},
			[{ $set: { status: { $ifNull: ['$previous_status', null] } } }]
		)
	}

	/**
	 * **Chỉ cập nhật là đang quét (SCANNING) nếu thỏa điều kiện sau:**
	 * - Nếu inbound: `scannable = true` và `status <> "instock"`
	 * - Nếu outbound: `scannable = true` và `status = "instock"`
	 *
	 * **Chỉ persist `previous_status` & `previous_storage_location` nếu đang quét nhập kho (để restore nếu người dùng không lưu lại)**
	 */
	public async bulkWriteInventoryEpcs({
		action,
		payload
	}: {
		action: StockFlow
		payload: {
			epcs: Array<{
				epc: string
				mo_no: string
				factory_shoes_style: string
				color_sn: string
				size_numcode: string
				factory_code_produce: string
			}>
			deviceSerialNumber: string
		}
	}): Promise<void> {
		// const isDeduplicationEnabled = await this.cacheManager.get<boolean>('cached:rfid:enable_deduplicate_inbound_epc')

		const isScannable: UpdateQuery<FinishedGoodsEpcDocument> | UpdateWithAggregationPipeline = {
			$ne: [{ $ifNull: ['$scannable', true] }, false]
		}

		const isScanning: UpdateQuery<FinishedGoodsEpcDocument> | UpdateWithAggregationPipeline = {
			$eq: ['$status', FinishedGoodsEpcStatus.SCANNING]
		}

		const isInbound: boolean = action === 'inbound'
		const isOutbound: boolean = action === 'outbound'

		const bulkWriteOptions = payload.epcs.map((item) => ({
			updateOne: {
				filter: { epc: item.epc },
				update: [
					{
						$set: {
							epc: item.epc,
							scannable: { $ifNull: ['$scannable', true] },
							deleted: { $cond: [isScannable, false, '$deleted'] }, // Restore if scannable
							mo_no: item.mo_no,
							factory_shoes_style: item.factory_shoes_style,
							color_sn: item.color_sn,
							size_numcode: item.size_numcode,
							last_scanned_at: new Date(),
							factory_code_produce: item.factory_code_produce,
							previous_status: {
								$cond: [
									isScannable,
									{ $cond: [isScanning, '$previous_status', { $ifNull: ['$status', null] }] },
									'$previous_status'
								]
							},
							status: {
								$cond: [isScannable, FinishedGoodsEpcStatus.SCANNING, { $ifNull: ['$status', null] }]
							},
							inbound_device_sn: isInbound ? payload.deviceSerialNumber : '$inbound_device_sn',
							previous_storage_location: isInbound
								? {
										$cond: [
											isScannable,
											{
												$cond: [
													isScanning,
													'$previous_storage_location', // if scanning → keep previous storage location
													{ $ifNull: ['$storage_location', null] } // if first scan → use current storage location
												]
											},
											'$previous_storage_location'
										]
									}
								: '$previous_storage_location',
							storage_location: isInbound
								? { $cond: [isScannable, null, '$storage_location'] }
								: '$storage_location',
							outbound_device_sn: isOutbound ? payload.deviceSerialNumber : '$outbound_device_sn'
						}
					}
				],
				setDefaultsOnInsert: true,
				upsert: true
			}
		}))

		await this.finishedGoodsEpcModel.bulkWrite(bulkWriteOptions, {
			writeConcern: { w: 'majority' },
			ordered: false,
			timestamps: true
		})
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION)
	public async exchangeManufacturingOrder(pendingExchangeEpcs: Array<string>, targetMo: string): Promise<void> {
		const epcs = await this.finishedGoodsEpcModel
			.find(
				{
					epc: { $in: pendingExchangeEpcs },
					mo_no: { $ne: targetMo },
					status: FinishedGoodsEpcStatus.SCANNING,
					previous_status: FinishedGoodsEpcStatus.IN_STOCK
				},
				{ mo_no: 1, size_numcode: 1 }
			)
			.read('primary')
			.session(this.txHost.tx)
			.lean()

		const changes = new Map<string, Map<string, number>>()
		for (const epc of epcs) {
			this.addLedgerChange(changes, epc.mo_no, epc.size_numcode, -1)
			this.addLedgerChange(changes, targetMo, epc.size_numcode, 1)
		}

		await this.reconcileExchangeLedgers(changes)

		await this.finishedGoodsEpcMatchModel.updateMany(
			{ epc: { $in: pendingExchangeEpcs } },
			[{ $set: { old_mo_no: '$mo_no' } }, { $set: { mo_no: targetMo } }],
			{ session: this.txHost.tx }
		)

		await this.finishedGoodsEpcModel.updateMany(
			{ epc: { $in: pendingExchangeEpcs } },
			{ mo_no: targetMo },
			{ session: this.txHost.tx }
		)
	}

	private addLedgerChange(changes: Map<string, Map<string, number>>, mo: string, size: string, amount: number): void {
		const sizes = changes.get(mo) ?? new Map<string, number>()
		sizes.set(size, (sizes.get(size) ?? 0) + amount)
		changes.set(mo, sizes)
	}

	private async reconcileExchangeLedgers(changes: Map<string, Map<string, number>>): Promise<void> {
		for (const [mo, sizes] of changes) {
			for (const [size, amount] of sizes) if (amount === 0) sizes.delete(size)
			if (sizes.size === 0) changes.delete(mo)
		}
		if (changes.size > 0) {
			const orders = await this.manufacturingOrderModel
				.find({ mo_no: { $in: [...changes.keys()] } })
				.read('primary')
				.session(this.txHost.tx)
				.lean()
			const ordersByMo = new Map(orders.map((order) => [order.mo_no, order]))
			const yearMonth = format(new Date(), 'yyyy-MM')

			for (const [mo, sizes] of changes) {
				const order = ordersByMo.get(mo)
				if (!order?.size_ledger) throw new Error(`Missing manufacturing order ledger: ${mo}`)
				for (const size of sizes.keys()) {
					if (!Object.hasOwn(order.size_ledger, size) || size.includes('.') || size.startsWith('$'))
						throw new Error(`Missing or invalid size ${size} in manufacturing order ${mo}`)
				}

				const increments = Object.fromEntries(
					[...sizes].map(([size, amount]) => [`size_ledger.${size}.stocked_in_qty`, amount])
				)
				const targetConditions = [...sizes]
					.filter(([, amount]) => amount > 0)
					.map(([size, amount]) => {
						const path = `$size_ledger.${size}`
						return {
							$and: [
								{ $isNumber: `${path}.order_qty` },
								{
									$lte: [
										{
											$subtract: [
												{
													$add: [
														{ $ifNull: [`${path}.stocked_in_qty`, 0] },
														{ $ifNull: [`${path}.total_return_tx`, 0] },
														amount
													]
												},
												{ $ifNull: [`${path}.total_recall_tx`, 0] }
											]
										},
										`${path}.order_qty`
									]
								}
							]
						}
					})
				const update = await this.manufacturingOrderModel.updateOne(
					{ mo_no: mo, ...(targetConditions.length > 0 && { $expr: { $and: targetConditions } }) },
					{ $inc: increments },
					{ session: this.txHost.tx }
				)
				if (update.matchedCount !== 1)
					throw new ExcessInboundOrderException('Inbound order exceeded the persisted manufacturing-order limit')

				const audit = await this.moInventoryAuditModel
					.findOne({ mo_no: mo, year_month: yearMonth })
					.read('primary')
					.session(this.txHost.tx)
					.lean()
				const defaults: Record<string, number> = {}
				for (const [size, ledger] of Object.entries(order.size_ledger)) {
					if (audit && Object.hasOwn(audit.size_ledger, size)) continue
					defaults[`size_ledger.${size}.order_qty`] = ledger.order_qty
					defaults[`size_ledger.${size}.beginning_inventory_qty`] = 0
					if (!sizes.has(size)) defaults[`size_ledger.${size}.stocked_in_qty`] = 0
					defaults[`size_ledger.${size}.shipped_out_qty`] = 0
					defaults[`size_ledger.${size}.supplemental_stocked_in_qty`] = 0
					defaults[`size_ledger.${size}.supplemental_shipped_out_qty`] = 0
				}
				await this.moInventoryAuditModel.updateOne(
					{ mo_no: mo, year_month: yearMonth },
					{
						$setOnInsert: { mo_no: mo, year_month: yearMonth, inventory_closure_status: 'pending' },
						$set: defaults,
						$inc: increments
					},
					{ session: this.txHost.tx, upsert: true }
				)
			}
		}
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION)
	public async upsertEpcsMatch(data: UpsertEpcsMatchData, insertOnly: boolean = false): Promise<void> {
		if (!insertOnly) {
			const targets = new Map(data.map((item) => [item.epc, item]))
			const epcs = await this.finishedGoodsEpcModel
				.find(
					{
						epc: { $in: [...targets.keys()] },
						status: FinishedGoodsEpcStatus.SCANNING,
						previous_status: FinishedGoodsEpcStatus.IN_STOCK
					},
					{ epc: 1, mo_no: 1, size_numcode: 1 }
				)
				.read('primary')
				.session(this.txHost.tx)
				.lean()
			const changes = new Map<string, Map<string, number>>()
			for (const epc of epcs) {
				const target = targets.get(epc.epc)
				if (!target || (target.mo_no === epc.mo_no && target.size_numcode === epc.size_numcode)) continue
				this.addLedgerChange(changes, epc.mo_no, epc.size_numcode, -1)
				this.addLedgerChange(changes, target.mo_no, target.size_numcode, 1)
			}
			await this.reconcileExchangeLedgers(changes)
		}

		const bulkWriteOptions: mongo.BulkWriteOptions & MongooseBulkWriteOptions = {
			session: this.txHost.tx,
			ordered: false,
			timestamps: true
		}

		await this.finishedGoodsEpcMatchModel.bulkWrite(
			data.map((item) => ({
				updateOne: {
					filter: { epc: item.epc },
					update: [
						{ $set: { old_mo_no: '$mo_no' } },
						...(insertOnly
							? []
							: [
									{
										$set: {
											mo_no: item.mo_no,
											factory_code_produce: item.factory_code_produce,
											cust_shoes_style: item.cust_shoes_style,
											factory_shoes_style: item.factory_shoes_style,
											color_sn: item.color_sn,
											size_numcode: item.size_numcode
										}
									}
								])
					],
					upsert: true
				}
			})),
			bulkWriteOptions
		)

		await this.finishedGoodsEpcModel.bulkWrite(
			data.map((item) => ({
				updateOne: {
					filter: { epc: item.epc },
					update: {
						$set: {
							mo_no: item.mo_no,
							factory_code_produce: item.factory_code_produce,
							cust_shoes_style: item.cust_shoes_style,
							factory_shoes_style: item.factory_shoes_style,
							color_sn: item.color_sn,
							size_numcode: item.size_numcode
						}
					}
				}
			})),
			bulkWriteOptions
		)
	}
}
