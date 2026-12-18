export class EarlierRollbackUnresolvedException extends Error {
	constructor() {
		super('An earlier inventory rollback must be resolved')
		this.name = EarlierRollbackUnresolvedException.name
	}
}
