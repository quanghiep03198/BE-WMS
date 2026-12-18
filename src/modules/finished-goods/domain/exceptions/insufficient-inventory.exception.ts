/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-08-14
 */

/**
 * @description Ngoại lệ được ném ra khi tồn kho không đủ để thực hiện thao tác xuất hàng.
 */
export class InsufficientInventoryException extends Error {
	constructor(message = 'Insufficient inventory', options?: ErrorOptions) {
		super(message, options)
		this.name = InsufficientInventoryException.name
		Object.setPrototypeOf(this, new.target.prototype)
	}
}
