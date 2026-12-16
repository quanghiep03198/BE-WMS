import { type BullRootModuleOptions } from '@nestjs/bullmq'
import { registerAs } from '@nestjs/config'

import { env } from '@common/utils'

export const BULLMQ_CONFIG_TOKEN = Symbol('bullmq')

export default registerAs(BULLMQ_CONFIG_TOKEN, (): BullRootModuleOptions => ({
	connection: {
		host: env('REDIS_HOST'),
		port: env('REDIS_PORT', { serialize: (value): number => Number.parseInt(value) }),
		password: env('REDIS_PASSWORD'),
		db: env('REDIS_DB', { fallbackValue: 0, serialize: (value): number => Number.parseInt(value) })
	},
	defaultJobOptions: {
		removeOnFail: false,
		removeOnComplete: true,
		attempts: 3,
		backoff: {
			type: 'fixed',
			delay: 3000
		}
	}
}))

export const BULLMQ_JOBS_GAUGE = 'bullmq_jobs_gauge'
export const BULLMQ_JOBS_COUNTER = 'bullmq_jobs_total'
