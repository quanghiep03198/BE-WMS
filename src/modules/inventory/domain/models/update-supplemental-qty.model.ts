import { AggregateRoot } from '@nestjs/cqrs'
import { flatten } from 'flat'

import { IUser } from '@modules/user/domain/interfaces'
import { UpdatedInventorySupplementalQtyEvent } from '../events/updated-inventory-supplemental-qty/updated-inventory-supplemental-qty.event'
import { SupplementalQtyExcessException } from '../exceptions'

export class UpdateSupplementalQtyModel extends AggregateRoot {
	private updateMap: Map<
		string,
		{ size_numcode: string; supplemental_stocked_in_qty: number; supplemental_shipped_out_qty: number }
	>

	constructor(
		private readonly yearMonth: string,
		private readonly manufacturingOrder: string,
		private readonly fluctuation: Array<{
			size_numcode: string
			order_qty: number
			beginning_inventory_qty: number
			stocked_in_qty: number
			shipped_out_qty: number
			supplemental_stocked_in_qty: number
			supplemental_shipped_out_qty: number
			final_inventory_qty: number
		}>,
		private readonly update: Array<{
			size_numcode: string
			supplemental_stocked_in_qty: number
			supplemental_shipped_out_qty: number
		}>,
		public readonly updatedBy: Pick<IUser, 'username' | 'display_name'>
	) {
		super()
		this.updateMap = new Map(this.update.map((item) => [item.size_numcode, item]))
	}

	public updateSupplementalQty(): Record<
		`size_ledger.${string}.supplemental_stocked_in_qty` | `size_ledger.${string}.supplemental_shipped_out_qty`,
		number
	> {
		const updateExpression = this.getUpdateExpression()

		this.assertOrderNotExcessed(updateExpression)

		this.apply(
			new UpdatedInventorySupplementalQtyEvent(this.yearMonth, this.manufacturingOrder, this.update, this.updatedBy)
		)

		return this.getUpdatePayload(updateExpression)
	}

	private getUpdateExpression() {
		return this.fluctuation.map((item) => ({
			...item,
			supplemental_stocked_in_qty:
				this.updateMap.get(item.size_numcode)?.supplemental_stocked_in_qty ?? item.supplemental_stocked_in_qty,
			supplemental_shipped_out_qty:
				this.updateMap.get(item.size_numcode)?.supplemental_shipped_out_qty ?? item.supplemental_shipped_out_qty
		}))
	}

	private assertOrderNotExcessed(
		updateExpression: Array<{
			size_numcode: string
			order_qty: number
			beginning_inventory_qty: number
			stocked_in_qty: number
			shipped_out_qty: number
			final_inventory_qty: number
			supplemental_stocked_in_qty: number
			supplemental_shipped_out_qty: number
		}>
	) {
		const isOrderExcessed = updateExpression.some((update) => {
			const orderQty = update.order_qty

			const intakeQty = update.beginning_inventory_qty + update.stocked_in_qty + update.supplemental_stocked_in_qty
			const outtakeQty = update.shipped_out_qty + update.supplemental_shipped_out_qty

			const isOverIntake = orderQty - intakeQty < 0 // * Số lượng nhập vượt quá số lượng đặt hàng
			const isOverOuttake = orderQty - outtakeQty < 0 // * Số lượng xuất vượt quá số lượng đặt hàng
			const isInsufficient = intakeQty < outtakeQty // * Số lượng nhập không đủ để đáp ứng số lượng xuất

			return isOverIntake || isOverOuttake || isInsufficient
		})

		if (isOrderExcessed) throw new SupplementalQtyExcessException()
	}

	private getUpdatePayload(
		updateExpression: Array<{
			size_numcode: string
			order_qty: number
			beginning_inventory_qty: number
			stocked_in_qty: number
			shipped_out_qty: number
			final_inventory_qty: number
			supplemental_stocked_in_qty: number
			supplemental_shipped_out_qty: number
		}>
	) {
		return flatten<
			Record<
				'size_ledger',
				Record<string, { supplemental_stocked_in_qty: number; supplemental_shipped_out_qty: number }>
			>,
			Record<
				`size_ledger.${string}.supplemental_stocked_in_qty` | `size_ledger.${string}.supplemental_shipped_out_qty`,
				number
			>
		>({
			size_ledger: updateExpression
				.filter((item) => this.updateMap.has(item.size_numcode))
				.reduce((acc, curr) => {
					return {
						...acc,
						[curr.size_numcode]: {
							supplemental_stocked_in_qty: curr.supplemental_stocked_in_qty,
							supplemental_shipped_out_qty: curr.supplemental_shipped_out_qty
						}
					}
				}, {})
		})
	}
}
