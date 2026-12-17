/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-12
 */

/**
 * @description Ngoại lệ được ném ra khi cập nhật EPC của thành phẩm thất bại nhằm đảm bảo tính toàn vẹn của dữ liệu
 */
export class UpdateFinishedGoodsEpcsConflictException extends Error {
	constructor(message: string = 'Failed to update finished goods EPC') {
		super(message)
		this.name = UpdateFinishedGoodsEpcsConflictException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
