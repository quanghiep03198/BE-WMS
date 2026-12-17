import { AggregateRoot } from '@nestjs/cqrs'
import { entries, groupBy } from 'lodash'

import { StockedOutEvent } from '../events/stocked-out/stocked-out.event'
import { ExcessOutboundOrderException } from '../exceptions/excess-order.exception'
import { InsufficientInventoryException } from '../exceptions/insufficient-inventory.exception'
import { ElectronicProductCode } from '../value-objects/epc.vo'
import { SizeNumber } from '../value-objects/size-number.vo'
import { isValidMoSizeProgress, type MoSizeProgress } from './mo-size-progress'

type PoSizeProgress = {
	size_numcode: SizeNumber
	order_qty: number
	shipped_out_qty: number
}

type MoSizeInventory = MoSizeProgress & { mo_no: string }

type MoSizeShippedQty = { mo_no: string; size_numcode: SizeNumber; shipped_out_qty: number }
type SizeShippedQty = { size_numcode: SizeNumber; shipped_out_qty: number }

const MO_SIZE_KEY_SEPARATOR = '/'

/**
 * @description Đại diện cho một giao dịch xuất kho, kiểm tra tiến độ PO và tồn kho MO trước khi phát sinh sự kiện xuất kho.
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 */
export class StockOutTransaction extends AggregateRoot {
	constructor(
		private readonly id: string,
		private readonly pendingShipOutEpcs: Array<ElectronicProductCode>,
		private readonly moInventories: Array<MoSizeInventory>,
		private readonly poOutboundProgress: Array<PoSizeProgress> = []
	) {
		super()
	}

	/**
	 * @description Kiểm tra các EPC xuất kho so với tiến độ PO và tồn kho MO, sau đó phát sinh sự kiện StockedOutEvent.
	 * @author [quanghiep03198](https://github.com/quanghiep03198)
	 * @returns {string} Mã giao dịch xuất kho
	 * @throws {ExcessOutboundOrderException} Nếu bất kỳ kích thước nào vượt quá tiến độ PO
	 * @throws {InsufficientInventoryException} Nếu bất kỳ MO/kích thước nào có tồn kho không đủ
	 */
	public stockOut(): string {
		this.assertNoExcessPurchaseOrder()
		this.assertSufficientMoInventory()
		this.apply(new StockedOutEvent(this.pendingShipOutEpcs))
		return this.id
	}

	/**
	 * @description Kiểm tra xem tiến độ PO có bị vượt quá hay không trước khi xuất kho.
	 * @author [quanghiep03198](https://github.com/quanghiep03198)
	 * @throws {ExcessOutboundOrderException} Nếu bất kỳ kích thước nào có số lượng xuất vướt quá số lượng đặt đơn của size trong PO
	 */
	private assertNoExcessPurchaseOrder(): void {
		const shippedBySize = this.getShippedQtyBySize()

		const excessedSizes = this.poOutboundProgress
			.map((progress) => {
				const shipped = shippedBySize.find((item) => progress.size_numcode.isEqual(item.size_numcode))
				return {
					size_numcode: progress.size_numcode.getValue(),
					missing_qty: progress.order_qty - progress.shipped_out_qty - (shipped?.shipped_out_qty ?? 0)
				}
			})
			.filter((size) => size.missing_qty < 0)

		if (excessedSizes.length > 0)
			throw new ExcessOutboundOrderException('Outbound order already excessed', { cause: excessedSizes })
	}


	/**
	 * @description Kiểm tra xem tồn kho MO có đủ để xuất kho hay không.
	 * @author [quanghiep03198](https://github.com/quanghiep03198)
	 * @throws {InsufficientInventoryException} Nếu bất kỳ MO/kích thước nào có tồn kho không đủ
	 */
	private assertSufficientMoInventory(): void {
		const invalidMoSizes: Array<{ mo_no: string; size_numcode: string; xf_deficit: number }> = []

		for (const { mo_no, size_numcode, shipped_out_qty } of this.getShippedQtyByMoAndSize()) {
			const inventory = this.moInventories.find(
				(item) => item.mo_no === mo_no && item.size_numcode.isEqual(size_numcode)
			)
			if (isValidMoSizeProgress(inventory, 0, shipped_out_qty)) continue
			invalidMoSizes.push({
				mo_no,
				size_numcode: size_numcode.getValue(),
				xf_deficit: (inventory?.instock_qty ?? 0) - shipped_out_qty
			})
		}

		if (invalidMoSizes.length > 0)
			throw new InsufficientInventoryException('MO size inventory or order limit violated for ship-out', {
				cause: invalidMoSizes
			})
	}

	private getShippedQtyBySize(): SizeShippedQty[] {
		return entries(groupBy(this.pendingShipOutEpcs, (epc) => epc.getSize())).map(([size, epcs]) => ({
			size_numcode: new SizeNumber(size),
			shipped_out_qty: epcs.length
		}))
	}

	private getShippedQtyByMoAndSize(): MoSizeShippedQty[] {
		const groups = groupBy(
			this.pendingShipOutEpcs,
			(epc) => `${epc.getManufacturingOrder()}${MO_SIZE_KEY_SEPARATOR}${epc.getSize()}`
		)
		return entries(groups).map(([key, epcs]) => {
			const [mo_no, size] = key.split(MO_SIZE_KEY_SEPARATOR)
			return { mo_no, size_numcode: new SizeNumber(size), shipped_out_qty: epcs.length }
		})
	}
}
