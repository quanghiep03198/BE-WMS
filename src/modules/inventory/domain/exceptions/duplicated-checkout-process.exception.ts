/**
 * @description Ngoại lệ được ném ra khi đã có một tiến trình kiểm kê (checkout) đang diễn ra, không thể thực hiện thao tác kiểm kê mới.
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-18
 */
export class DuplicatedCheckoutProcessException extends Error {
	constructor(message: string = 'A checkout process is already in progress') {
		super(message)
		this.name = DuplicatedCheckoutProcessException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
