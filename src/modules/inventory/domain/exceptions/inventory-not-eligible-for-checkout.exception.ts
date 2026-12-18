export class InventoryNotEligibleForCheckoutException extends Error {
	constructor() {
		super('Inventory is not eligible for checkout')
		this.name = InventoryNotEligibleForCheckoutException.name
	}
}
