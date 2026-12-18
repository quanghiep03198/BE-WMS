import { mergeRollbackInventory } from '@modules/inventory/domain/models/inventory-audit-rollback-merge'

it('preserves pre-rollback movements and applies newer adjustments without counting them twice', () => {
	const result = mergeRollbackInventory(
		{
			order_qty: 100,
			beginning_inventory_qty: 20,
			stocked_in_qty: 7,
			shipped_out_qty: 2,
			supplemental_stocked_in_qty: 0,
			supplemental_shipped_out_qty: 0
		},
		{
			order_qty: 100,
			beginning_inventory_qty: 10,
			stocked_in_qty: 5,
			shipped_out_qty: 1,
			supplemental_stocked_in_qty: 10,
			supplemental_shipped_out_qty: 4
		},
		{
			order_qty: 100,
			beginning_inventory_qty: 0,
			stocked_in_qty: 2,
			shipped_out_qty: 1,
			supplemental_stocked_in_qty: 3,
			supplemental_shipped_out_qty: 0
		},
		{ supplemental_stocked_in_qty: true }
	)

	expect(result).toEqual({
		order_qty: 100,
		beginning_inventory_qty: 20,
		stocked_in_qty: 7,
		shipped_out_qty: 2,
		supplemental_stocked_in_qty: 3,
		supplemental_shipped_out_qty: 4
	})
})
