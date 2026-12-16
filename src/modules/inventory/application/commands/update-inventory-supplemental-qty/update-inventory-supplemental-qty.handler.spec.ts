import { EventPublisher } from '@nestjs/cqrs'
import { Types } from 'mongoose'

import type { IInventoryAuditRepository } from '../../ports/inventory-audit.repository.port'
import { UpdateInventorySupplementalQtyCommand } from './update-inventory-supplemental-qty.command'
import { UpdateInventorySupplementalQtyHandler } from './update-inventory-supplemental-qty.handler'

it('saves a supplemental quantity for an existing inventory audit', async () => {
	const user = { _id: new Types.ObjectId(), username: 'operator', display_name: 'Operator', roles: [] }
	const filter = { year_month: '2026-11', mo_no: 'MO-1' }
	const saveSupplementalQty = jest.fn()
	const repository = {
		getMonthlyInventoryAudit: async () => ({
			isPlaceholder: false,
			canRollback: false,
			values: [
				{
					size_ledger: [
						{
							size_numcode: '8',
							order_qty: 20,
							beginning_inventory_qty: 0,
							stocked_in_qty: 5,
							shipped_out_qty: 0,
							supplemental_stocked_in_qty: 0,
							supplemental_shipped_out_qty: 0,
							final_inventory_qty: 5
						},
						{
							size_numcode: '9',
							order_qty: 20,
							beginning_inventory_qty: 0,
							stocked_in_qty: 5,
							shipped_out_qty: 0,
							supplemental_stocked_in_qty: 4,
							supplemental_shipped_out_qty: 0,
							final_inventory_qty: 9
						}
					]
				}
			]
		}),
		saveSupplementalQty
	}
	const eventPublisher = { mergeObjectContext: () => ({ commit: jest.fn() }) }
	const handler = new UpdateInventorySupplementalQtyHandler(
		repository as IInventoryAuditRepository,
		eventPublisher as EventPublisher
	)

	await handler.execute(
		new UpdateInventorySupplementalQtyCommand(
			filter,
			[{ size_numcode: '8', supplemental_stocked_in_qty: 3, supplemental_shipped_out_qty: 0 }],
			user
		)
	)

	expect(saveSupplementalQty).toHaveBeenCalledWith(
		filter,
		{
			'size_ledger.8.supplemental_stocked_in_qty': 3,
			'size_ledger.8.supplemental_shipped_out_qty': 0
		},
		user._id
	)
})
