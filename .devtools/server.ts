import 'dotenv/config'
import { createApp } from './app'
import { withMongo } from './mongo'
import {
	createRedis,
	createTestSql,
	executeRestore,
	listTransactions,
	previewRestore,
	type RestoreContext
} from './restore'
import { listEpcOptions, listMos, sampleEpcs, sendEpcs } from './scan'

async function main() {
	const port = Number(process.env.DEVTOOLS_PORT || 3105)
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DEVTOOLS_PORT')
	const withRestore = async <T>(database: string, operation: (context: RestoreContext) => Promise<T>) => {
		const redis = createRedis(),
			sql = createTestSql()
		try {
			return await withMongo(database, async (mongo) => operation({ ...mongo, redis, sql }))
		} finally {
			try {
				await sql.disconnect()
			} finally {
				redis.disconnect()
			}
		}
	}
	const app = createApp(
		{
			listMos: (settings) => withMongo(settings.database, listMos),
			options: (settings, request) => withMongo(settings.database, (context) => listEpcOptions(context, request)),
			sample: (settings, request) => withMongo(settings.database, (context) => sampleEpcs(context, request)),
			send: sendEpcs,
			transactions: async (_settings, flow) => {
				const redis = createRedis()
				try {
					return await listTransactions(redis, flow)
				} finally {
					redis.disconnect()
				}
			},
			preview: (settings, request) => withRestore(settings.database, (context) => previewRestore(context, request)),
			restore: (settings, request) => withRestore(settings.database, (context) => executeRestore(context, request))
		},
		{ port }
	)
	const shutdown = async () => {
		try {
			await app.close()
		} catch {
			console.error('RFID Lab shutdown failed')
			process.exitCode = 1
		}
	}
	process.once('SIGINT', shutdown)
	process.once('SIGTERM', shutdown)
	await app.listen({ host: '127.0.0.1', port })
	console.log(`RFID Lab: http://localhost:${port} (local development only)`)
}
main().catch((error: unknown) => {
	console.error('RFID Lab could not start:', error instanceof Error ? error.message : 'Unknown error')
	process.exitCode = 1
})
