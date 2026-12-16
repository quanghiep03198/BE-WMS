import type { FilterQuery } from 'mongoose'

import { ManufacturingOrderDocument } from '@modules/order/schemas/manufacturing-order.schema'

export function createManufacturingOrderCapacityFilter(
	manufacturingOrder: string,
	deltas: ReadonlyMap<string, { stockedInQty: number; shippedOutQty: number }>
): FilterQuery<ManufacturingOrderDocument> {
	const capacityConditions = [...deltas]
		.filter(([, delta]) => delta.stockedInQty > 0)
		.map(([size, { stockedInQty }]) => {
			const path = `$size_ledger.${size}`
			return {
				$and: [
					{ $isNumber: `${path}.order_qty` },
					{
						$lte: [
							{
								$subtract: [
									{
										$add: [
											{ $ifNull: [`${path}.stocked_in_qty`, 0] },
											{ $ifNull: [`${path}.total_return_tx`, 0] },
											stockedInQty
										]
									},
									{ $ifNull: [`${path}.total_recall_tx`, 0] }
								]
							},
							`${path}.order_qty`
						]
					}
				]
			}
		})

	return {
		mo_no: manufacturingOrder,
		...(capacityConditions.length > 0 && { $expr: { $and: capacityConditions } })
	}
}
