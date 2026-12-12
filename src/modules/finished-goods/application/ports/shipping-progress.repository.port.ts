import { SizeNumber } from '@modules/finished-goods/domain/value-objects/size-number.vo'

export interface IShippingProgressRepository {
	getPoOutboundProgress(
		purchaseOrder: string
	): Promise<Array<{ size_numcode: SizeNumber; order_qty: number; accumulated_qty: number }>>

	applyShippingProgressForStockOut(
		transactionId: string,
		pendingInventoryFluctuation: Array<{
			mo_no: string
			po: string | null | undefined
			factory_code_produce: string
			factory_shoes_style: string
			color_sn: string
			size_ledger: Record<string, { shipped_out_qty: number }>
		}>
	): Promise<void>
}

export const SHIPPING_PROGRESS_REPOSITORY = Symbol('IShippingProgressRepository')
