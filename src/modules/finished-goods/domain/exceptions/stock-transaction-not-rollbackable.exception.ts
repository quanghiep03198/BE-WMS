/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-12
 */

/**
 * @description Ngoại lệ được ném ra khi giao dịch kho không thể được hoàn tác.
 */
export class StockTransactionNotRollbackableException extends Error {
	constructor(message = 'Stock transaction can no longer be rolled back', options?: ErrorOptions) {
		super(message, options)
		this.name = StockTransactionNotRollbackableException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
