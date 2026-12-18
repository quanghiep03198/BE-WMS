export class RollbackNotAvailableException extends Error {
	constructor() {
		super('Rollback is not available')
		this.name = RollbackNotAvailableException.name
	}
}
