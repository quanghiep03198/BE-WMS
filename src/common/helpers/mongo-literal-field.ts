/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-22
 * @description Retrieves the value of a literal field from the input object.
 */
export function getLiteralField(input: unknown, field: string): Record<string, unknown> {
	return { $getField: { field: { $literal: field }, input: { $ifNull: [input, {}] } } }
}

/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-22
 * @description Sets a literal field in the input object with the specified value function.
 */
export function setLiteralField(
	input: unknown,
	field: string,
	value: (previous: Record<string, unknown>) => unknown
): Record<string, unknown> {
	return {
		$let: {
			vars: { source: { $ifNull: [input, {}] } },
			in: {
				$setField: {
					input: '$$source',
					field: { $literal: field },
					value: value(getLiteralField('$$source', field))
				}
			}
		}
	}
}
