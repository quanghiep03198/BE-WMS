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
	accumulated_qty: number
}

type MoSizeInventory = MoSizeProgress & { mo_no: string }

type MoSizeShippedQty = { mo_no: string; size_numcode: SizeNumber; shipped_out_qty: number }
type SizeShippedQty = { size_numcode: SizeNumber; shipped_out_qty: number }

const MO_SIZE_KEY_SEPARATOR = '/'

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
	 * @description Validates the outgoing EPCs against the PO progress and MO inventories, then raises StockedOutEvent.
	 * @author quanghiep03198
	 * @returns the transaction id
	 * @throws ExcessOutboundOrderException if any size would exceed the purchase order quantity
	 * @throws InsufficientInventoryException if any MO/size has insufficient stock
	 */
	public stockOut(): string {
		this.assertNoExcessPurchaseOrder()
		this.assertSufficientMoInventory()

		this.apply(new StockedOutEvent(this.pendingShipOutEpcs))

		return this.id
	}

	private assertNoExcessPurchaseOrder(): void {
		const shippedBySize = this.getShippedQtyBySize()

		const excessedSizes = this.poOutboundProgress
			.map((progress) => {
				const shipped = shippedBySize.find((item) => progress.size_numcode.isEqual(item.size_numcode))

				return {
					size_numcode: progress.size_numcode.getValue(),
					missing_qty: progress.order_qty - progress.accumulated_qty - (shipped?.shipped_out_qty ?? 0)
				}
			})
			.filter((size) => size.missing_qty < 0)

		if (excessedSizes.length > 0)
			throw new ExcessOutboundOrderException('Outbound order already excessed', { cause: excessedSizes })
	}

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
