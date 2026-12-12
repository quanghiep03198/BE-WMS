export class ManufacturingOrderCapacityExceededError extends Error {
	constructor() {
		super('Manufacturing order capacity exceeded')
		this.name = ManufacturingOrderCapacityExceededError.name
	}
}
