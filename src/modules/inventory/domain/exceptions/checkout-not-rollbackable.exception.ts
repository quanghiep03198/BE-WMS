export class CheckoutNotRollbackableException extends Error {
	constructor() {
		super('Checkout is not eligible for rollback')
		this.name = CheckoutNotRollbackableException.name
	}
}
