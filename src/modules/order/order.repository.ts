import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { InjectDataSource } from '@nestjs/typeorm'
import { LeanDocument } from 'mongoose'
import { DataSource } from 'typeorm'

import { SuperJson } from '@common/utils'
import { DATA_SOURCE_ERP, DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { SizeNumber } from '@modules/finished-goods/domain/value-objects/size-number.vo'
import { IOrderRepository } from './order.repository.interface'
import {
	ManufacturingOrder,
	ManufacturingOrderDocument,
	ManufacturingOrderModel
} from './schemas/manufacturing-order.schema'
import { orderSearchFilter } from './schemas/order-search-grams.plugin'
import { PurchaseOrder, PurchaseOrderDocument, PurchaseOrderModel } from './schemas/purchase-order.schema'
import moSizeRunQuery from './sql/manufacturing-order.sql'
import { SizeRun, TManufacturingOrder } from './types'

@Injectable()
export class OrderRepository implements IOrderRepository {
	constructor(
		@InjectDataSource(DATA_SOURCE_ERP)
		private readonly dataSourceERP: DataSource,
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly manufacturingOrderModel: ManufacturingOrderModel,
		@InjectModel(PurchaseOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly purchaseOrderModel: PurchaseOrderModel
	) {}

	public async getOneRawManufacturingOrder(targetMo: string, moSeq: string = '001'): Promise<TManufacturingOrder> {
		const [result] = await this.dataSourceERP
			.query<Array<TManufacturingOrder & { sizes: string }>>(moSizeRunQuery, [targetMo, moSeq])
			.then((records) =>
				records.map((record) => ({
					...record,
					sizes: SuperJson.parse<Array<SizeRun>>(record.sizes)
				}))
			)

		return result
	}

	public async getOneManufacturingOrder(manufacturingOrder: string): Promise<ManufacturingOrderDocument> {
		return await this.manufacturingOrderModel
			.findOne({ mo_no: manufacturingOrder })
			.lean<ManufacturingOrderDocument>(true)
	}

	public async getManyManufacturingOrders(
		manufacturingOrders: Array<string>
	): Promise<Array<ManufacturingOrderDocument>> {
		return await this.manufacturingOrderModel
			.find({ mo_no: { $in: manufacturingOrders } })
			.lean<Array<ManufacturingOrderDocument>>(true)
	}

	public async searchManufacturingOrder(searchTerm: string): Promise<Array<Record<'mo_no', string>>> {
		return await this.manufacturingOrderModel
			.find(orderSearchFilter('mo_no', searchTerm))
			.hint('mo_search_ngrams_idx')
			.select('mo_no')
			.sort({ mo_no: -1 })
			.lean<Array<{ mo_no: string }>>(true)
			.limit(5)
	}

	public async searchSimilarSpecsManufacturingOrder(
		targetMo: string,
		sizeNumber: string | undefined,
		searchTerm: string
	): Promise<Array<Record<'mo_no', string>>> {
		const targetManufacturingOrder = await this.getOneManufacturingOrder(targetMo)

		return await this.manufacturingOrderModel
			.find({
				...orderSearchFilter('mo_no', searchTerm),
				...(sizeNumber && { size_numcode: sizeNumber }),
				brand_name: targetManufacturingOrder.brand_name,
				factory_shoes_style: targetManufacturingOrder.factory_shoes_style,
				color_sn: targetManufacturingOrder.color_sn
			})
			.hint('mo_search_ngrams_idx')
			.select('mo_no')
			.sort({ mo_no: -1 })
			.lean<Array<{ mo_no: string }>>(true)
			.limit(5)
	}

	public async searchPurchaseOrder(
		searchTerm: string,
		shouldFilterAllBrands?: boolean
	): Promise<
		Array<{
			po: string
			order_qty: number
			brand_name: string
			factory_shoes_style: string
			color_sn: string
			is_completed: boolean
		}>
	> {
		{
			const docs = await this.purchaseOrderModel
				.find({
					...orderSearchFilter('po', searchTerm),
					brand_name:
						typeof shouldFilterAllBrands === 'boolean' && shouldFilterAllBrands ? 'UGG' : { $exists: true }
				})
				.hint('po_search_ngrams_idx')
				.lean(true)
				.select('-_id po order_qty brand_name factory_shoes_style color_sn shipping_progress')
				.limit(5)

			return docs.map((doc) => {
				const isCompleted = Object.values(doc.shipping_progress).every(
					(sizeLedger) => sizeLedger.order_qty - sizeLedger.shipped_out_qty === 0
				)

				return {
					po: doc.po,
					order_qty: doc.order_qty,
					brand_name: doc.brand_name,
					factory_shoes_style: doc.factory_shoes_style,
					color_sn: doc.color_sn,
					is_completed: isCompleted
				}
			})
		}
	}

	public async getManufacturingOrderInventory(
		manufacturingOrder: string
	): ReturnType<IOrderRepository['getManufacturingOrderInventory']> {
		const result = await this.manufacturingOrderModel
			.aggregate<{
				mo_no: string
				size_numcode: string
				order_qty: number
				instock_qty: number
				shipped_out_qty: number
				missing_qty: number
			}>([
				{ $match: { mo_no: manufacturingOrder } },
				{ $project: { _id: 0, mo_no: 1, ledger: { $objectToArray: '$size_ledger' } } },
				{ $unwind: '$ledger' },
				{
					$set: {
						instock_qty: {
							$subtract: [
								{
									$add: [
										{ $ifNull: ['$ledger.v.stocked_in_qty', 0] },
										{ $ifNull: ['$ledger.v.total_return_tx', 0] }
									]
								},
								{ $ifNull: ['$ledger.v.total_recall_tx', 0] }
								// {
								// 	$add: [
								// 		{ $ifNull: ['$ledger.v.total_recall_tx', 0] },
								// 		{ $ifNull: ['$ledger.v.shipped_out_qty', 0] }
								// 	]
								// }
							]
						}
					}
				},
				{
					$project: {
						mo_no: 1,
						size_numcode: '$ledger.k',
						order_qty: '$ledger.v.order_qty',
						instock_qty: 1,
						shipped_out_qty: { $ifNull: ['$ledger.v.shipped_out_qty', 0] },
						missing_qty: { $subtract: ['$ledger.v.order_qty', '$instock_qty'] }
					}
				}
			])
			.read('primary')

		return result.map((item) => ({
			mo_no: item.mo_no,
			size_numcode: new SizeNumber(item.size_numcode),
			order_qty: item.order_qty,
			instock_qty: item.instock_qty,
			shipped_out_qty: item.shipped_out_qty
		}))
	}

	public async getOnePurchaseOrder(purchaseOrder: string): Promise<LeanDocument<PurchaseOrderDocument>> {
		return await this.purchaseOrderModel
			.findOne({ po: purchaseOrder })
			.lean<LeanDocument<PurchaseOrderDocument>>(true)
	}

	public async getPurchaseOrders(purchaseOrders: string[]): Promise<LeanDocument<PurchaseOrderDocument>[]> {
		return await this.purchaseOrderModel
			.find({ po: { $in: purchaseOrders } })
			.lean<LeanDocument<PurchaseOrderDocument>[]>(true)
	}

	public async getPurchaseOrderSnapshots(
		purchaseOrders: string[]
	): Promise<
		Array<Pick<PurchaseOrderDocument, 'po' | 'order_qty' | 'brand_name' | 'factory_shoes_style' | 'color_sn'>>
	> {
		if (purchaseOrders.length === 0) return []
		return await this.purchaseOrderModel
			.find({ po: { $in: purchaseOrders } })
			.select('po order_qty brand_name factory_shoes_style color_sn')
			.lean()
	}
}
