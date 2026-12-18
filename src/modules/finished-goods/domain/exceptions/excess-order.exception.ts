/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-08-14
 */

/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @description Ngoại lệ được ném ra khi đơn hàng nhập hoặc xuất vượt quá giới hạn cho phép.
 */

/**
 * @description Ngoại lệ được ném ra khi đơn hàng nhập vượt sản lượng quy định.
 */
export class ExcessInboundOrderException extends Error {
	constructor(message = 'Inbound order exceeded limit', options?: ErrorOptions) {
		super(message, options)
		this.name = ExcessInboundOrderException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}

/**
 * @description Ngoại lệ được ném ra khi xuất vượt quá số lượng của đơn hàng
 */
export class ExcessOutboundOrderException extends Error {
	constructor(message = 'Outbound order exceeded limit', options?: ErrorOptions) {
		super(message, options)
		this.name = ExcessOutboundOrderException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
