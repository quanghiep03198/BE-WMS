/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-12
 */

/**
 * @description Ngoại lệ khi update dữ liệu vượt quá sản lượng mục tiêu của lệnh sản xuất trong database nhằm đảm bảo tính toàn vẹn của dữ liệu
 */
export class ManufacturingOrderCapacityExceededError extends Error {
	constructor(message: string = 'Manufacturing order capacity exceeded') {
		super(message)
		this.name = ManufacturingOrderCapacityExceededError.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
