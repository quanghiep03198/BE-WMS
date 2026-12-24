import { flatten } from 'flat'
import crypto from 'node:crypto'

export function generateCacheKey(filter: AnyObject): string {
	const flat = flatten<AnyObject, AnyObject>(filter)

	const sortedFilter = Object.keys(flat)
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
		.reduce<Record<string, unknown>>((acc, key) => {
			acc[key] = flat[key]
			return acc
		}, {})

	return crypto.createHash('sha256').update(JSON.stringify(sortedFilter)).digest('hex')
}
