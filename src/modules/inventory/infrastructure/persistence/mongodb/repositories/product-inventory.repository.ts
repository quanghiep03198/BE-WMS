import { MongoQueryBuilder } from '@common/helpers/mongo-query-builder'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { IProductionInventoryRepository } from '@modules/inventory/application/ports/production-inventory.repository.port'
import { GetProductionInventoryQuery } from '@modules/inventory/application/queries/get-production-inventory/get-production-inventory.query'
import { ManufacturingOrder, ManufacturingOrderModel } from '@modules/order/schemas/manufacturing-order.schema'
import { PurchaseOrder, PurchaseOrderModel } from '@modules/order/schemas/purchase-order.schema'
import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { format } from 'date-fns'
import isEmpty from 'lodash/isEmpty'
import type { FilterQuery } from 'mongoose'
import { instockManufacturingOrderPipeline } from '../pipelines/instock-manufacturing-order.pipeline'
import { stagingPurchaseOrdersPipeline } from '../pipelines/staging-purchase-orders.pipeline'
import type { MoInventoryAuditDocument } from '../schemas/inventory-audit.schema'
import { MoInventoryAudit, MoInventoryAuditModel } from '../schemas/inventory-audit.schema'

@Injectable()
export class ProductInventoryRepository implements IProductionInventoryRepository {
	constructor(
		@InjectModel(MoInventoryAudit.name, DATA_WAREHOUSE_CONNECTION)
		private readonly moInventoryAuditModel: MoInventoryAuditModel,
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly manufacturingOrderModel: ManufacturingOrderModel,
		@InjectModel(PurchaseOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly purchaseOrderModel: PurchaseOrderModel
	) {}

	public async getProductionInventory(query: GetProductionInventoryQuery) {
		const filterQueries = await this.buildFilterQueries(query)

		const [inbound, outbound] = await Promise.all([
			this.getInstockManufacturingOrders(query, filterQueries),
			this.getOutboundPurchaseOrders(filterQueries)
		])

		const sizes: Array<{ size_numcode: string; qty: number }> = Object.entries(
			inbound
				.flatMap((item) => item.size_ledger)
				.reduce<Record<string, number>>((acc, curr) => {
					acc[curr.size_numcode] = (acc[curr.size_numcode] || 0) + curr.qty
					return acc
				}, {})
		).map(([size_numcode, qty]) => ({ size_numcode, qty }))

		return {
			inbound,
			outbound,
			sizes
		}
	}

	private async buildFilterQueries(query: GetProductionInventoryQuery & Record<string, any>) {
		const currentYearMonth = format(new Date(), 'yyyy-MM')
		const allYearMonths = await this.moInventoryAuditModel.findOne(
			{},
			{ _id: 0, year_month: 1 },
			{ sort: { year_month: -1 }, lean: true }
		)
		const latestYearMonth = allYearMonths?.year_month

		const yearMonth = currentYearMonth === latestYearMonth ? currentYearMonth : latestYearMonth

		const filterQueries = MongoQueryBuilder.from({
			brand_name: query.brandName,
			factory_shoes_style: query.shoeStyle,
			color_sn: query.color,
			year_month: yearMonth
		})
			.whereFieldsAreEqual('brand_name', 'factory_shoes_style', 'color_sn', 'year_month')
			.build()

		return filterQueries
	}

	async getInstockManufacturingOrders(
		query: GetProductionInventoryQuery,
		preBuiltQuery?: FilterQuery<MoInventoryAuditDocument>
	) {
		const filterQueries =
			preBuiltQuery && !isEmpty(preBuiltQuery) ? preBuiltQuery : await this.buildFilterQueries(query)

		return await this.moInventoryAuditModel.aggregate<{
			mo_no: string
			last_inbound_date: string | null
			order_qty: number
			instock_qty: number
			size_ledger: Array<{ size_numcode: string; qty: number }>
		}>(instockManufacturingOrderPipeline(filterQueries))
	}

	private async getOutboundPurchaseOrders(filterQueries: FilterQuery<MoInventoryAuditDocument>) {
		return await this.purchaseOrderModel.aggregate<{
			po: string
			order_qty: number
			shipped_out_qty: number
			last_outbound_date: string | null
			size_ledger: Array<{ size_numcode: string; qty: number }>
		}>(stagingPurchaseOrdersPipeline(filterQueries))
	}
}
