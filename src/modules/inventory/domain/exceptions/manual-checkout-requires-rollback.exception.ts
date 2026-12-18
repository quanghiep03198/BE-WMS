export class ManualCheckoutRequiresRollbackException extends Error {
	constructor() {
		super('Manual checkout is only available after rollback on day two')
		this.name = ManualCheckoutRequiresRollbackException.name
	}
}
