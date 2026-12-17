import { AggregateRoot } from '@nestjs/cqrs'
import { entries, groupBy } from 'lodash'

import { StockedInEvent } from '../events/stocked-in/stocked-in.event'
import { ExcessInboundOrderException } from '../exceptions/excess-order.exception'
import { NoEligibleInStockEpcException } from '../exceptions/no-eligible-stock-move-epc.exception'
import { ElectronicProductCode } from '../value-objects/epc.vo'
import { SizeNumber } from '../value-objects/size-number.vo'
import { isValidMoSizeProgress, type MoSizeProgress } from './mo-size-progress'

type SizeInboundQty = { size_numcode: SizeNumber; inbound_qty: number }
type ExcessedSize = { size_numcode: string; missing_qty: number }

export class StockInTransaction extends AggregateRoot {
	constructor(
		private readonly id: string,
		private readonly pendingInStockEpcs: Array<ElectronicProductCode>,
		private readonly moInventory: Array<MoSizeProgress> = []
	) {
		super()
	}

	/**
	 * @description Kiểm tra các EPC nhập kho so với tồn kho MO, sau đó phát sinh sự kiện StockedInEvent.
	 * @author [quanghiep03198](https://github.com/quanghiep03198)
	 * @returns {string} Mã giao dịch nhập kho
	 * @throws {NoEligibleInStockEpcException} nếu không có EPC nào đủ điều kiện để nhập kho
	 * @throws {ExcessInboundOrderException} nếu số lượng nhập kho vượt quá số lượng sản lượng quy định
	 */
	public stockIn(): string {
		this.assertHasPendingEpcs()
		this.assertNoExcessOrder()

		this.apply(new StockedInEvent(this.pendingInStockEpcs))

		return this.id
	}

	private assertHasPendingEpcs(): void {
		if (this.pendingInStockEpcs.length === 0) throw new NoEligibleInStockEpcException()
	}

	private assertNoExcessOrder(): void {
		const excessedSizes: ExcessedSize[] = []

		for (const { size_numcode, inbound_qty } of this.getInboundQtyBySize()) {
			const progress = this.moInventory.find((item) => item.size_numcode.isEqual(size_numcode))

			if (isValidMoSizeProgress(progress, inbound_qty)) continue

			excessedSizes.push({
				size_numcode: size_numcode.getValue(),
				missing_qty: this.calculateRemainingQty(progress, inbound_qty)
			})
		}

		console.log('excessedSizes', excessedSizes)

		if (excessedSizes.length > 0) throw new ExcessInboundOrderException('', { cause: excessedSizes })
	}

	private getInboundQtyBySize(): SizeInboundQty[] {
		return entries(groupBy(this.pendingInStockEpcs, (epc) => epc.getSize())).map(([size, epcs]) => ({
			size_numcode: new SizeNumber(size),
			inbound_qty: epcs.length
		}))
	}

	/**
	 * Remaining order quantity after the incoming stock-in (negative = excess).
	 * If the size has no progress or an unlimited/unknown order quantity, falls back to -inbound_qty.
	 */
	private calculateRemainingQty(progress: MoSizeProgress | undefined, inboundQty: number): number {
		console.log('progress', progress)

		if (!progress || !Number.isFinite(progress.order_qty)) return -inboundQty

		return progress.order_qty - progress.instock_qty - inboundQty
	}
}
