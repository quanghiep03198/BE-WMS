/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-12
 */

/**
 * @description Ngoại lệ khi giao dịch tồn kho không rollback được dữ liệu ở database nhằm đảm bảo tính toàn vẹn của dữ liệu
 */
export class NoStockTransactionRolledbackException extends Error {
	constructor(message: string = 'Stock transaction was not rolled back') {
		super(message)
		this.name = NoStockTransactionRolledbackException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
