import { LeanDocument } from 'mongoose'

import { SizeNumber } from '@modules/finished-goods/domain/value-objects/size-number.vo'
import { ManufacturingOrderDocument } from './schemas/manufacturing-order.schema'
import { PurchaseOrderDocument } from './schemas/purchase-order.schema'
import { TManufacturingOrder } from './types'

export interface IOrderRepository {
	/**
	 * @description Search for manufacturing orders by a search term.
	 * @param searchTerm
	 */
	searchManufacturingOrder(searchTerm: string): Promise<Array<Record<'mo_no', string>>>

	searchSimilarSpecsManufacturingOrder(
		targetMo: string,
		sizeNumber: string | undefined,
		searchTerm: string
	): Promise<Array<Record<'mo_no', string>>>

	searchPurchaseOrder(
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
	>

	/**
	 * @description Get one raw manufacturing order by its identifier and optional sequence number from MSSQL.
	 * @param manufacturingOrder
	 * @param moSeq
	 */
	getOneRawManufacturingOrder(manufacturingOrder: string, moSeq?: string): Promise<TManufacturingOrder>

	/**
	 * @description Get multiple manufacturing orders by their identifiers from MongoDB.
	 * @param manufacturingOrders
	 */
	getManyManufacturingOrders(manufacturingOrders: Array<string>): Promise<Array<ManufacturingOrderDocument>>

	/**
	 * @description Get one manufacturing order by its identifier from MongoDB.
	 * @param manufacturingOrder
	 */
	getOneManufacturingOrder(manufacturingOrder: string): Promise<ManufacturingOrderDocument>

	/**
	 * @description Get one purchase order by its identifier from MongoDB.
	 * @param purchaseOrder
	 */
	getOnePurchaseOrder(purchaseOrder: string): Promise<LeanDocument<PurchaseOrderDocument>>

	/**
	 * @description Get the inventory of a manufacturing order by its identifier from MongoDB.
	 * @param manufacturingOrder
	 */
	getManufacturingOrderInventory(manufacturingOrder: string): Promise<
		Array<{
			mo_no: string
			size_numcode: SizeNumber
			order_qty: number
			instock_qty: number
			shipped_out_qty: number
		}>
	>

	/**
	 * @description Get multiple purchase orders by their identifiers from MongoDB.
	 * @param purchaseOrders
	 */
	getPurchaseOrders(purchaseOrders: string[]): Promise<LeanDocument<PurchaseOrderDocument>[]>
	getPurchaseOrderSnapshots(
		purchaseOrders: string[]
	): Promise<
		Array<Pick<PurchaseOrderDocument, 'po' | 'order_qty' | 'brand_name' | 'factory_shoes_style' | 'color_sn'>>
	>
}
