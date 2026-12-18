export interface InventoryAuditSize {
	order_qty: number
	beginning_inventory_qty: number
	stocked_in_qty: number
	shipped_out_qty: number
	supplemental_stocked_in_qty: number
	supplemental_shipped_out_qty: number
}

export type InventoryAuditSizeWithNullableBeginning = Omit<InventoryAuditSize, 'beginning_inventory_qty'> & {
	beginning_inventory_qty: number | null
}

export function mergeRollbackInventory(
	recalculated: InventoryAuditSize,
	snapshot: InventoryAuditSize,
	changes: InventoryAuditSize,
	edited: Partial<Record<'supplemental_stocked_in_qty' | 'supplemental_shipped_out_qty', boolean>>
): InventoryAuditSize
export function mergeRollbackInventory(
	recalculated: InventoryAuditSizeWithNullableBeginning,
	snapshot: InventoryAuditSizeWithNullableBeginning,
	changes: InventoryAuditSizeWithNullableBeginning,
	edited: Partial<Record<'supplemental_stocked_in_qty' | 'supplemental_shipped_out_qty', boolean>>
): InventoryAuditSizeWithNullableBeginning
export function mergeRollbackInventory(
	recalculated: InventoryAuditSizeWithNullableBeginning,
	snapshot: InventoryAuditSizeWithNullableBeginning,
	changes: InventoryAuditSizeWithNullableBeginning,
	edited: Partial<Record<'supplemental_stocked_in_qty' | 'supplemental_shipped_out_qty', boolean>>
): InventoryAuditSizeWithNullableBeginning {
	return {
		order_qty: recalculated.order_qty,
		beginning_inventory_qty: recalculated.beginning_inventory_qty,
		stocked_in_qty: snapshot.stocked_in_qty + changes.stocked_in_qty,
		shipped_out_qty: snapshot.shipped_out_qty + changes.shipped_out_qty,
		supplemental_stocked_in_qty: edited.supplemental_stocked_in_qty
			? changes.supplemental_stocked_in_qty
			: snapshot.supplemental_stocked_in_qty,
		supplemental_shipped_out_qty: edited.supplemental_shipped_out_qty
			? changes.supplemental_shipped_out_qty
			: snapshot.supplemental_shipped_out_qty
	}
}
