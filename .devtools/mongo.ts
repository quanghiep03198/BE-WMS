import { mongo } from 'mongoose'
import { databaseSchema, DevtoolError } from './config'

export type MongoContext = { client: mongo.MongoClient; db: mongo.Db }

export async function withMongo<T>(database: string, operation: (context: MongoContext) => Promise<T>): Promise<T> {
	const dbName = databaseSchema.parse(database)
	let client: mongo.MongoClient | undefined
	const issues: string[] = []
	for (const port of [27017, 27018, 27019]) {
		const candidate = new mongo.MongoClient(`mongodb://127.0.0.1:${port}`, {
			serverSelectionTimeoutMS: 5000,
			directConnection: true
		})
		let primary = false
		try {
			await candidate.connect()
			const hello = await candidate.db('admin').command({ hello: 1 })
			primary = hello.isWritablePrimary === true && hello.setName === 'rs0'
			if (!primary) issues.push(`${port}: not a writable rs0 primary`)
		} catch {
			issues.push(`${port}: connection failed`)
		}
		if (primary) {
			client = candidate
			break
		}
		await candidate.close()
	}
	if (!client) throw new DevtoolError(`Mongo local rs0 primary unavailable (${issues.join('; ')})`, 502)
	try {
		return await operation({ client, db: client.db(dbName) })
	} finally {
		await client.close()
	}
}
