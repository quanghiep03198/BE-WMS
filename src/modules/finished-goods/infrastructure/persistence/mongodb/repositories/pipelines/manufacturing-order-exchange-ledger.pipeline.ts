import type { FilterQuery } from 'mongoose'

import { getLiteralField } from '@common/helpers/mongo-literal-field'
import { ManufacturingOrderDocument } from '@modules/order/schemas/manufacturing-order.schema'

export function createManufacturingOrderCapacityFilter(
	manufacturingOrder: string,
	deltas: ReadonlyMap<string, { stockedInQty: number; shippedOutQty: number }>
): FilterQuery<ManufacturingOrderDocument> {
	const capacityConditions = [...deltas]
		.filter(([, delta]) => delta.stockedInQty > 0)
		.map(([size, { stockedInQty }]) => {
			const path = `$size_ledger.${size}`
			const sizeValue = size.includes('.') ? getLiteralField('$size_ledger', size) : null
			const fieldValue = (field: string) => (sizeValue ? getLiteralField(sizeValue, field) : `${path}.${field}`)
			return {
				$and: [
					{ $isNumber: fieldValue('order_qty') },
					{
						$lte: [
							{
								$subtract: [
									{
										$add: [
											{ $ifNull: [fieldValue('stocked_in_qty'), 0] },
											{ $ifNull: [fieldValue('total_return_tx'), 0] },
											stockedInQty
										]
									},
									{ $ifNull: [fieldValue('total_recall_tx'), 0] }
								]
							},
							fieldValue('order_qty')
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
