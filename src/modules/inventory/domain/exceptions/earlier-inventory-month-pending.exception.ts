export class EarlierInventoryMonthPendingException extends Error {
	constructor() {
		super('An earlier inventory month must be checked out first')
		this.name = EarlierInventoryMonthPendingException.name
	}
}
