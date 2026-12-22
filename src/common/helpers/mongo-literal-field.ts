export function getLiteralField(input: unknown, field: string): Record<string, unknown> {
	return { $getField: { field: { $literal: field }, input: { $ifNull: [input, {}] } } }
}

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

export function parseSizeLedgerPath(path: string): { size: string; field: string } {
	const match = /^size_ledger\.(.+)\.([^.]+)$/.exec(path)
	if (!match) throw new Error(`Invalid size ledger path: ${path}`)
	return { size: match[1], field: match[2] }
}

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
