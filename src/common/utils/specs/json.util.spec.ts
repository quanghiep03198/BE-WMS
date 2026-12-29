import { SuperJson } from '../json.util'

describe('SuperJson.stringify', () => {
	it('encodes each nested container once and preserves JSON primitive handling', () => {
		const input = { items: [null, false, 0, '10', undefined, { id: 1 }], missing: undefined }
		const items = [null, false, 0, '10', null, '{"id":1}']
		expect(SuperJson.stringify(input)).toBe(JSON.stringify({ items: JSON.stringify(items) }))
	})

	it('stops transforming children at the depth limit', () => {
		const input = { outer: { inner: [1] } }
		expect(SuperJson.stringify(input, 0)).toBe(JSON.stringify(input))
		expect(SuperJson.stringify(input, 1)).toBe(JSON.stringify({ outer: '{"inner":[1]}' }))
	})

	it('indents array elements but keeps object property values compact', () => {
		const input = [{ child: { id: 1 } }]
		const element = JSON.stringify({ child: '{"id":1}' }, null, 2)
		expect(SuperJson.stringify(input, -1, 2)).toBe(JSON.stringify([element], null, 2))
	})

	it('encodes dates and regular expressions and isolates serialization failures', () => {
		const date = new Date(0)
		const input = [date, /abc/i, new Date(NaN), { amount: BigInt(1) }]
		expect(JSON.parse(SuperJson.stringify(input))).toEqual([
			JSON.stringify(date.toISOString()),
			'"/abc/i"',
			'Invalid Date',
			'[object Object]'
		])
	})
})
