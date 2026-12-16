import { model } from 'mongoose'

import { MoInventoryAuditSchema } from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema'
import { ManufacturingOrderSchema } from '@modules/order/schemas/manufacturing-order.schema'
import { FinishedGoodsEpcMatchSchema } from '../../schemas/epc-match.schema'
import { FinishedGoodsEpcSchema } from '../../schemas/finished-goods-epc.schema'

describe('MO swap revision schema', () => {
	it.each([
		['Epc', FinishedGoodsEpcSchema],
		['Match', FinishedGoodsEpcMatchSchema],
		['Order', ManufacturingOrderSchema],
		['Audit', MoInventoryAuditSchema]
	])('stores and validates the %s revision as a non-negative integer', (name, schema) => {
		const Document = model(`MoSwapRevisionTest${name}`, schema)
		const good = new Document({ revision: '4' })
		const bad = new Document({ revision: -1 })
		const fraction = new Document({ revision: 1.5 })

		expect(good.get('revision')).toBe(4)
		expect(good.validateSync(['revision'])).toBeUndefined()
		expect(bad.validateSync(['revision'])?.errors.revision).toBeDefined()
		expect(fraction.validateSync(['revision'])?.errors.revision).toBeDefined()
	})
})
