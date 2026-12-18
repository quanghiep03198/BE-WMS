export class AlreadyCheckedOutException extends Error {
	constructor(public readonly message: string = 'Inventory audit has already been checked out') {
		super(message)
		this.name = 'AlreadyCheckedOutException'
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
