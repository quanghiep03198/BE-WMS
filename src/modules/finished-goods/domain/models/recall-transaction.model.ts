import { AggregateRoot } from '@nestjs/cqrs'
import { entries, groupBy } from 'lodash'

import { RecalledFromStockEvent } from '../events/recalled-from-stock/recalled-from-stock.event'
import { InsufficientInventoryException } from '../exceptions/insufficient-inventory.exception'
import { NoEligibleRecallEpcException } from '../exceptions/no-eligible-stock-move-epc.exception'
import { ElectronicProductCode } from '../value-objects/epc.vo'
import { SizeNumber } from '../value-objects/size-number.vo'
import { isValidMoSizeProgress, type MoSizeProgress } from './mo-size-progress'

type SizeRecallQty = { size_numcode: SizeNumber; recall_qty: number }
type InvalidRecallSize = { size_numcode: string; instock_qty: number }

export class RecallFromStockTransaction extends AggregateRoot {
	constructor(
		private readonly id: string,
		private readonly pendingRecallEpcs: Array<ElectronicProductCode>,
		private readonly moInventory: Array<MoSizeProgress> = []
	) {
		super()
	}

	/**
	 * Validates the recalled EPCs against the MO inventory, then raises RecalledFromStockEvent.
	 * @returns the transaction id
	 * @throws InsufficientInventoryException if any size has insufficient stock for the recall
	 */
	public recallFromStock(): string {
		this.assertHasPendingRecallEpcs()
		this.assertSufficientInventory()

		this.apply(new RecalledFromStockEvent(this.pendingRecallEpcs))

		return this.id
	}

	private assertHasPendingRecallEpcs(): void {
		if (this.pendingRecallEpcs.length === 0) {
			throw new NoEligibleRecallEpcException()
		}
	}

	private assertSufficientInventory(): void {
		const invalidSizes: InvalidRecallSize[] = []

		for (const { size_numcode, recall_qty } of this.getRecallQtyBySize()) {
			const progress = this.moInventory.find((item) => item.size_numcode.isEqual(size_numcode))

			if (isValidMoSizeProgress(progress, -recall_qty)) continue

			invalidSizes.push({
				size_numcode: size_numcode.getValue(),
				instock_qty: (progress?.instock_qty ?? 0) - recall_qty
			})
		}

		if (invalidSizes.length > 0)
			throw new InsufficientInventoryException('MO size inventory or order limit violated for recall', {
				cause: invalidSizes
			})
	}

	private getRecallQtyBySize(): SizeRecallQty[] {
		return entries(groupBy(this.pendingRecallEpcs, (epc) => epc.getSize())).map(([size, epcs]) => ({
			size_numcode: new SizeNumber(size),
			recall_qty: epcs.length
		}))
	}
}
