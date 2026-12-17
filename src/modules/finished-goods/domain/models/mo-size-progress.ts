import type { SizeNumber } from '../value-objects/size-number.vo'

export type MoSizeProgress = {
	size_numcode: SizeNumber
	order_qty: number
	instock_qty: number
	shipped_out_qty: number
}

/** 
 * @description Kiểm tra tính hợp lệ của tiến độ MO sau khi áp dụng các thay đổi về nhập và xuất kho 
 * @param progress Tiến độ MO hiện tại
 * @param intakeDelta Số lượng nhập kho mới
 * @param shipmentDelta Số lượng xuất kho mới (mặc định là 0)
 * @returns {boolean} Kết quả hợp lệ
 * 
 * **Hợp lệ nếu thỏa mãn các điều kiện sau:**
 * - Số lượng nhập kho mới + Số lượng tồn kho hiên tại không được vượt quá số lượng đặt hàng
 * - Số lượng đã xuất kho không được vượt quá số lượng thực tế còn trong kho
 * - Số lượng thực tế còn trong kho không được vượt quá số lượng đặt hàng
 */
export function isValidMoSizeProgress(
	progress: MoSizeProgress | undefined,
	intakeDelta: number,
	shipmentDelta = 0
): boolean {
	if (!progress || !Number.isFinite(progress.order_qty)) return false

	/** Số lượng tích lũy thực tế sau khi cộng thêm lượng nhập mới */
	const effectiveIntake: number= progress.instock_qty + progress.shipped_out_qty + intakeDelta

	/** Số lượng đã xuất kho sau khi cộng thêm lượng xuất mới */
	const shippedOut: number = progress.shipped_out_qty + shipmentDelta

	const hasNonNegativeShipment: boolean = shippedOut >= 0
	const shipmentDoesNotExceedAvailableStock: boolean = shippedOut <= effectiveIntake
	const availableStockDoesNotExceedOrder: boolean = effectiveIntake <= progress.order_qty

	return (
		hasNonNegativeShipment &&
		shipmentDoesNotExceedAvailableStock &&
		availableStockDoesNotExceedOrder
	)
}
