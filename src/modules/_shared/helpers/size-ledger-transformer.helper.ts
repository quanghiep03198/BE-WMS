import { getLiteralField, setLiteralField } from '@common/helpers/mongo-literal-field'

/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-22
 * @description Parses a size ledger path into its size and field components.
 */
export function parseSizeLedgerPath(path: string): { size: string; field: string } {
	const match = /^size_ledger\.(.+)\.([^.]+)$/.exec(path)
	if (!match) throw new Error(`Invalid size ledger path: ${path}`)
	return { size: match[1], field: match[2] }
}

/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @since 2026-12-22
 * @description Increments fields in the size ledger based on the provided increments object.
 */
export function incrementSizeLedger(
	increments: Record<string, unknown>,
	input: string | Record<string, unknown> = '$size_ledger'
): string | Record<string, unknown> {
	const sizes = new Map<string, Array<[string, unknown]>>()
	for (const [path, increment] of Object.entries(increments)) {
		const { size, field } = parseSizeLedgerPath(path)
		const fields = sizes.get(size) ?? []
		fields.push([field, increment])
		sizes.set(size, fields)
	}

	let ledger = input
	for (const [size, fields] of sizes) {
		ledger = setLiteralField(ledger, size, (previous) => ({
			$mergeObjects: [
				{ $ifNull: [previous, {}] },
				Object.fromEntries(
					fields.map(([field, amount]) => [
						field,
						{ $add: [{ $ifNull: [getLiteralField(previous, field), 0] }, { $literal: amount }] }
					])
				)
			]
		}))
	}
	return ledger
}
