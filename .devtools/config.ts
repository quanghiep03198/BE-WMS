import { z } from 'zod'

export const DEFAULT_SETTINGS = { apiBaseUrl: 'http://localhost:3001', database: 'GL4_data_warehouse' }
export const MONGO_URI = 'mongodb://127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019/?replicaSet=rs0'
export const TEST_MSSQL_HOST = '10.30.0.18'
export const BODY_LIMIT = 1024 * 1024

export class DevtoolError extends Error {
	constructor(
		message: string,
		public readonly statusCode = 400
	) {
		super(message)
	}
}

export const databaseSchema = z
	.string()
	.trim()
	.min(1)
	.refine(
		(value) => Buffer.byteLength(value) < 64 && !/[\/\\."$*<>:|?\s\0]/.test(value),
		'Invalid Mongo database name'
	)

const settingsSchema = z
	.object({
		database: databaseSchema,
		apiBaseUrl: z
			.string()
			.trim()
			.url()
			.refine((value) => {
				const url = new URL(value)
				return (
					['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
				)
			}, 'API URL must use HTTP(S), without credentials, query or fragment')
	})
	.strict()

export type DevtoolSettings = z.infer<typeof settingsSchema>

export function parseSettings(input: unknown): DevtoolSettings {
	const settings = settingsSchema.parse(input)
	return { ...settings, apiBaseUrl: settings.apiBaseUrl.replace(/\/+$/, '') }
}
