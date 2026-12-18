export class SupplementalQtyExcessException extends Error {
	constructor(public readonly message: string = 'Supplemental quantity exceeds order quantity') {
		super(message)
		this.name = 'SupplementalQtyExcessException'
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
