/**
 * @description Ngoại lệ được ném ra khi chưa đến thời điểm thực hiện thao tác kiểm kê (checkout) trong tháng.
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-18
 */
export class CheckoutNotAvailableException extends Error {
	constructor(message: string = 'Checkout is not available at this time.') {
		super(message)
		this.name = CheckoutNotAvailableException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
