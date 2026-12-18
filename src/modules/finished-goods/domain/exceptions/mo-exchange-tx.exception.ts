/**
 * @description Ngoại lệ được ném ra khi không có EPC có thể trao đổi.
 */
export class NoExchangableEpcException extends Error {
	constructor(message = 'No exchangeable EPC found', options?: ErrorOptions) {
		super(message, options)
		this.name = NoExchangableEpcException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}

/**
 * @description Ngoại lệ được ném ra khi không có lệnh sản xuất `mo_no` có thể trao đổi.
 */
export class NoExchangableMoException extends Error {
	constructor(message = 'No exchangeable Manufacturing Order found', options?: ErrorOptions) {
		super(message, options)
		this.name = NoExchangableMoException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}

/**
 * @description Ngoại lệ được ném ra khi thông số sản phẩm (hình thể `factory_shoes_style` và màu sắc `color_sn`) của lệnh sản xuất không khớp.
 */
export class MismatchingMoSpecsException extends Error {
	constructor(message = "Manufacturing order's specs mismatch", options?: ErrorOptions) {
		super(message, options)
		this.name = MismatchingMoSpecsException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}

/**
 * @description Ngoại lệ được ném ra khi số size của sản phẩm không khớp.
 */
export class MismatchingSizeNumberException extends Error {
	constructor(message = 'Size number mismatch', options?: ErrorOptions) {
		super(message, options)
		this.name = MismatchingSizeNumberException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
