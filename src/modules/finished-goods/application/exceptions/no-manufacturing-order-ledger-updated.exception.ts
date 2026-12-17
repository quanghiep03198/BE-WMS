/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-12
 */

/**
 * @description Ngoại lệ này được ném ra khi cập nhật sổ cái lệnh sản xuất thất bại nhằm đảm bảo tính toàn vẹn của dữ liệu
 */
export class NoManfacturingOrderLedgerUpdatedException extends Error {
	constructor(message: string = 'Failed to update manufacturing order ledger') {
		super(message)
		this.name = NoManfacturingOrderLedgerUpdatedException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
