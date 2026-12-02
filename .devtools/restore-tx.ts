import 'dotenv/config'
import { parseArgs } from 'node:util'
import { DEFAULT_SETTINGS } from './config'
import { withMongo } from './mongo'
import { createRedis, createTestSql, executeRestore, listTransactions, previewRestore, RestoreError } from './restore'
import type { StockFlow } from './rfid'

async function main() {
	const { values } = parseArgs({
		options: {
			tx: { type: 'string' },
			database: { type: 'string', default: process.env.MONGO_DB_NAME || DEFAULT_SETTINGS.database }
		}
	})
	if (!values.tx) throw new Error('Missing --tx <transaction_id>')
	const redis = createRedis(),
		sql = createTestSql()
	try {
		let flow: StockFlow | undefined
		for (const candidate of ['inbound', 'outbound'] as const) {
			const { rows, issues } = await listTransactions(redis, candidate)
			for (const issue of issues) console.error(`${candidate}: ${issue}`)
			if (rows.some((row) => row.id === values.tx)) {
				flow = candidate
				break
			}
		}
		if (!flow) throw new Error('Transaction not found in Redis')
		const request = { id: values.tx, flow }
		await withMongo(values.database, async (mongo) => {
			const context = { ...mongo, redis, sql }
			const preview = await previewRestore(context, request)
			if (!preview.reversible) throw new Error(preview.issues.join('; '))
			console.log(await executeRestore(context, { ...request, fingerprint: preview.fingerprint }))
		})
	} finally {
		try {
			await sql.disconnect()
		} finally {
			redis.disconnect()
		}
	}
}

main().catch((error: unknown) => {
	if (error instanceof RestoreError)
		console.error({
			message: error.message,
			id: error.id,
			completed: error.completed,
			failedPhase: error.failedPhase,
			outcomeUnknown: error.outcomeUnknown
		})
	else console.error(error instanceof Error ? error.message : 'Restoration failed')
	process.exitCode = 1
})
