import { type ClientSession, type Connection } from 'mongoose'

const GUARD_BUCKETS = 64

function inventoryGuardBucket(mo: string): number {
	let hash = 2166136261
	for (const character of mo) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)
	return (hash >>> 0) % GUARD_BUCKETS
}

export async function guardInventoryAuditWrites(
	connection: Connection,
	session: ClientSession,
	months: string[],
	mos?: string[]
): Promise<void> {
	const buckets =
		mos === undefined
			? Array.from({ length: GUARD_BUCKETS }, (_, index) => index)
			: [...new Set(mos.map(inventoryGuardBucket))]
	const ids = months.flatMap((month) => buckets.map((bucket) => `${month}:${bucket}`)).sort()
	if (ids.length === 0) return
	await connection.collection<{ _id: string; revision: number }>('inventory_audit_write_guard').bulkWrite(
		ids.map((_id) => ({
			updateOne: {
				filter: { _id },
				update: { $inc: { revision: 1 } },
				upsert: true
			}
		})),
		{ session, ordered: true }
	)
}
