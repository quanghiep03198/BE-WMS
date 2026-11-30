export class NoEligibleInStockEpcException extends Error {
	constructor(message = 'No eligible stock in EPCs found', options?: ErrorOptions) {
		super(message, options)
		this.name = 'NoExchangableEpcException'
		Object.setPrototypeOf(this, new.target.prototype)
	}
}

export class NoEligibleRecallEpcException extends Error {
	constructor(message = 'No eligible recall EPCs found', options?: ErrorOptions) {
		super(message, options)
		this.name = 'NoEligibleRecallEpcException'
		Object.setPrototypeOf(this, new.target.prototype)
	}
}

export class NoEligibleStockOutEpcException extends Error {
	constructor(message = 'No eligible stock out EPCs found', options?: ErrorOptions) {
		super(message, options)
		this.name = 'NoEligibleStockOutEpcException'
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
