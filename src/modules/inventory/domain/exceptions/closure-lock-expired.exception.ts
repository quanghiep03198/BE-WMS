export class ClosureLockExpiredException extends Error {
	constructor() {
		super('Checkout or rollback lock expired')
		this.name = ClosureLockExpiredException.name
	}
}
