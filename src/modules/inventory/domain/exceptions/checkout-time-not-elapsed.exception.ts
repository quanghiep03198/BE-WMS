export class CheckoutTimeNotElapsedException extends Error {
	constructor(public readonly message: string = 'Checkout time is not elapsed') {
		super(message)
		this.name = 'InventoryAuditBlockedException'
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
