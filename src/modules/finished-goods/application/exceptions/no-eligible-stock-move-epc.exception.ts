/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-11-30
 */

/**
 * @description Ngoại lệ được ném ra khi không có EPC đủ điều kiện để thực hiện thao tác nhập kho.
 */
export class NoEligibleInStockEpcException extends Error {
	constructor(message = 'No eligible stock in EPCs found', options?: ErrorOptions) {
		super(message, options)
		this.name = NoEligibleInStockEpcException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}

/**
 * @description Ngoại lệ được ném ra khi không có EPC đủ điều kiện để thực hiện thao tác thu hồi.
 */
export class NoEligibleRecallEpcException extends Error {
	constructor(message = 'No eligible recall EPCs found', options?: ErrorOptions) {
		super(message, options)
		this.name = NoEligibleRecallEpcException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}

/**
 * @description Ngoại lệ được ném ra khi không có EPC đủ điều kiện để thực hiện thao tác xuất kho.
 */
export class NoEligibleStockOutEpcException extends Error {
	constructor(message = 'No eligible stock out EPCs found', options?: ErrorOptions) {
		super(message, options)
		this.name = NoEligibleStockOutEpcException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
