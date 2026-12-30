import { InjectTransactionHost, Transactional, TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { Cache, CACHE_MANAGER } from '@nestjs/cache-manager'
import { Inject, Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import {
	mongo,
	type FilterQuery,
	type MongooseBulkWriteOptions,
	type UpdateQuery,
	type UpdateWithAggregationPipeline
} from 'mongoose'

import { FALLBACK_VALUE } from '@common/constants'
import { VALID_EPC_PATTERN } from '@common/constants/regex'
import { MongoQueryBuilder } from '@common/helpers/mongo-query-builder'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { IDepartment } from '@modules/department/department.repository.interface'
import {
	NoEligibleInStockEpcException,
	NoEligibleRecallEpcException,
	NoEligibleStockOutEpcException
} from '@modules/finished-goods/application/exceptions/no-eligible-stock-move-epc.exception'
import {
	FinishedGoodsEpcMatchData,
	IFinishedGoodsEpcRepository
} from '@modules/finished-goods/application/ports/finished-goods-epc.repository.port'
import { GetScanningEpcsBySizeQuery } from '@modules/finished-goods/application/queries/get-scanning-epcs-by-size/get-scanning-epcs-by-size.query'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { StockFlow } from '@modules/finished-goods/domain/types'
import { ElectronicProductCode } from '@modules/finished-goods/domain/value-objects/epc.vo'
import { SizeNumber } from '@modules/finished-goods/domain/value-objects/size-number.vo'
import { IStorageLocation } from '@modules/warehouse/domain/interfaces/storage-location.interface'
import { FinishedGoodsEpcMatch, FinishedGoodsEpcMatchModel } from '../schemas/epc-match.schema'
import { FinishedGoodsEpc, FinishedGoodsEpcDocument, FinishedGoodsEpcModel } from '../schemas/finished-goods-epc.schema'
import {
	ManufacturingOrderExchangeLedgerRepository,
	type ManufacturingOrderExchangeLedgerChanges
} from './manufacturing-order-exchange-ledger.repository'
import { createStockOutFacetPipeline } from './pipelines/finished-goods-epc.pipeline'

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
		private readonly manufacturingOrderExchangeLedgerRepository: ManufacturingOrderExchangeLedgerRepository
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

		if (eligibleStockInEpcs.length === 0) {
			throw new NoEligibleInStockEpcException()
		}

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

		if (eligibleRecallEpcs.length === 0) throw new NoEligibleRecallEpcException()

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

		const aggregatedEpcData = await this.finishedGoodsEpcModel.aggregateWithDeleted(
			createStockOutFacetPipeline({ ...baseFilterQuery, mo_no: manufacturingOrders }, outboundSizeQuantities)
		)
		const extractedValues = Object.values<Partial<FinishedGoodsEpcDocument>[]>(aggregatedEpcData[0])
		const pendingOutboundEpcs = extractedValues.every((facetGroup) => Array.isArray(facetGroup))
			? extractedValues.flat()
			: []

		if (pendingOutboundEpcs.length === 0) throw new NoEligibleStockOutEpcException()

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
		filterQuery.epc = { $regex: VALID_EPC_PATTERN }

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
			sizes: Array<SizeNumber>
			stocked_in_sizes: Array<{ size_numcode: SizeNumber; qty: number }>
			shipped_out_sizes: Array<{ size_numcode: SizeNumber; qty: number }>
		}>
	> {
		const epcs = await this.finishedGoodsEpcModel
			.find(
				{
					inbound_device_sn: deviceSerialNumber,
					mo_no: { $in: sourceMos },
					scannable: true,
					epc: { $regex: VALID_EPC_PATTERN }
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
			const shippedOutSizes = new Map<string, number>()
			for (const item of value) {
				if (
					item.status === FinishedGoodsEpcStatus.SCANNING &&
					item.previous_status === FinishedGoodsEpcStatus.IN_STOCK
				)
					stockedInSizes.set(item.size_numcode, (stockedInSizes.get(item.size_numcode) ?? 0) + 1)
				if (
					item.status === FinishedGoodsEpcStatus.SCANNING &&
					item.previous_status === FinishedGoodsEpcStatus.SHIPPED
				)
					shippedOutSizes.set(item.size_numcode, (shippedOutSizes.get(item.size_numcode) ?? 0) + 1)
			}
			return {
				epcs: [...new Set(value.map((item) => item.epc))],
				mo_no,
				factory_shoes_style,
				color_sn,
				sizes: [...new Set(value.map((item) => item.size_numcode))].map((size) => new SizeNumber(size)),
				stocked_in_sizes: [...stockedInSizes].map(([size, qty]) => ({
					size_numcode: new SizeNumber(size),
					qty
				})),
				shipped_out_sizes: [...shippedOutSizes].map(([size, qty]) => ({
					size_numcode: new SizeNumber(size),
					qty
				}))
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
			filterQuery.outbound_device_sn = { $ne: null }
			filterQuery.inbound_at = { $ne: null }
			filterQuery.previous_status = FinishedGoodsEpcStatus.IN_STOCK
			filterQuery.deleted = false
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
			[
				{
					$set: {
						status: { $ifNull: ['$previous_status', null] },
						revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
					}
				}
			]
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
		const deviceSerialNumberExpression =
			payload.deviceSerialNumber === undefined ? undefined : { $literal: payload.deviceSerialNumber }

		const bulkWriteOptions = payload.epcs.map((item) => ({
			updateOne: {
				filter: { epc: item.epc },
				update: [
					{
						$set: {
							epc: { $literal: item.epc },
							revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] },
							scannable: { $ifNull: ['$scannable', true] },
							deleted: { $cond: [isScannable, false, '$deleted'] }, // Restore if scannable
							mo_no: { $literal: item.mo_no },
							factory_shoes_style: { $literal: item.factory_shoes_style },
							color_sn: { $literal: item.color_sn },
							size_numcode: { $literal: item.size_numcode },
							last_scanned_at: new Date(),
							factory_code_produce: { $literal: item.factory_code_produce },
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
							inbound_device_sn: isInbound ? deviceSerialNumberExpression : '$inbound_device_sn',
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
							outbound_device_sn: isOutbound ? deviceSerialNumberExpression : '$outbound_device_sn'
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
					previous_status: { $in: [FinishedGoodsEpcStatus.IN_STOCK, FinishedGoodsEpcStatus.SHIPPED] }
				},
				{ mo_no: 1, size_numcode: 1, previous_status: 1 }
			)
			.read('primary')
			.session(this.txHost.tx)
			.lean()

		const changes: ManufacturingOrderExchangeLedgerChanges = new Map()
		for (const epc of epcs) {
			const shippedOutQty = epc.previous_status === FinishedGoodsEpcStatus.SHIPPED ? 1 : 0
			this.addLedgerChange(changes, epc.mo_no, epc.size_numcode, -1, -shippedOutQty)
			this.addLedgerChange(changes, targetMo, epc.size_numcode, 1, shippedOutQty)
		}

		await this.manufacturingOrderExchangeLedgerRepository.reconcile(changes, this.txHost.tx)

		await this.finishedGoodsEpcMatchModel.updateMany(
			{ epc: { $in: pendingExchangeEpcs } },
			[
				{ $set: { old_mo_no: '$mo_no' } },
				{ $set: { mo_no: targetMo, revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } } }
			],
			{ session: this.txHost.tx }
		)

		await this.finishedGoodsEpcModel.updateMany(
			{ epc: { $in: pendingExchangeEpcs } },
			{ $set: { mo_no: targetMo }, $inc: { revision: 1 } },
			{ session: this.txHost.tx }
		)
	}

	private addLedgerChange(
		changes: ManufacturingOrderExchangeLedgerChanges,
		mo: string,
		size: string,
		stockedInQty: number,
		shippedOutQty: number
	): void {
		const sizes = changes.get(mo) ?? new Map<string, { stockedInQty: number; shippedOutQty: number }>()
		const current = sizes.get(size) ?? { stockedInQty: 0, shippedOutQty: 0 }
		sizes.set(size, {
			stockedInQty: current.stockedInQty + stockedInQty,
			shippedOutQty: current.shippedOutQty + shippedOutQty
		})
		changes.set(mo, sizes)
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION)
	public async insertEpcsMatchIfMissing(data: FinishedGoodsEpcMatchData[]): Promise<void> {
		if (!data.length) return
		const now = new Date()
		await this.finishedGoodsEpcMatchModel.bulkWrite(
			data.map(
				({ epc, mo_no, factory_shoes_style, cust_shoes_style, color_sn, factory_code_produce, size_numcode }) => ({
					updateOne: {
						filter: { epc },
						update: {
							$setOnInsert: {
								epc,
								mo_no,
								factory_shoes_style,
								cust_shoes_style,
								color_sn,
								factory_code_produce,
								size_numcode,
								created_at: now,
								updated_at: now
							}
						},
						upsert: true,
						timestamps: false
					}
				})
			),
			{ session: this.txHost.tx, ordered: false, timestamps: false }
		)
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION)
	public async upsertEpcsMatch(
		data: Array<{
			epc: string
			mo_no: string
			old_mo_no: string
			factory_shoes_style: string
			cust_shoes_style: string
			color_sn: string
			factory_code_produce: string
			size_numcode: string
		}>
	): Promise<void> {
		const targets = new Map(data.map((item) => [item.epc, item]))
		const epcs = await this.finishedGoodsEpcModel
			.find(
				{
					scannable: true,
					deleted: false,
					epc: { $in: [...targets.keys()] },
					previous_status: FinishedGoodsEpcStatus.IN_STOCK
				},
				{ epc: 1, mo_no: 1, size_numcode: 1 }
			)
			.read('primary')
			.session(this.txHost.tx)
			.lean()
		const changes: ManufacturingOrderExchangeLedgerChanges = new Map()
		for (const epc of epcs) {
			const target = targets.get(epc.epc)
			if (!target || (target.mo_no === epc.mo_no && target.size_numcode === epc.size_numcode)) continue
			this.addLedgerChange(changes, epc.mo_no, epc.size_numcode, -1, 0)
			this.addLedgerChange(changes, target.mo_no, target.size_numcode, 1, 0)
		}
		await this.manufacturingOrderExchangeLedgerRepository.reconcile(changes, this.txHost.tx)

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
						{
							$set: {
								mo_no: item.mo_no,
								factory_code_produce: item.factory_code_produce,
								cust_shoes_style: item.cust_shoes_style,
								factory_shoes_style: item.factory_shoes_style,
								color_sn: item.color_sn,
								size_numcode: item.size_numcode,
								revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
							}
						}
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
						},
						$inc: { revision: 1 }
					}
				}
			})),
			bulkWriteOptions
		)
	}
}
