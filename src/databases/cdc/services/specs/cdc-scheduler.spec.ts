import { randomInt } from 'node:crypto'

import { CdcSchedulerService } from '../cdc-scheduler.service'

jest.mock('node:crypto', () => ({
	...jest.requireActual('node:crypto'),
	randomInt: jest.fn(() => 0)
}))

describe('CDC scheduler', () => {
	it('uses a cryptographically secure random delay for initial polling jitter', async () => {
		const pollIntervalMs = 1000
		const randomIntMock = jest.mocked(randomInt)
		const scheduler = new CdcSchedulerService({ watchTable: jest.fn().mockResolvedValue('idle') } as never)

		try {
			scheduler.start([
				{
					options: {
						dataSourceToken: 'source',
						schema: 'dbo',
						sourceName: 'table',
						pollIntervalMs
					},
					instance: { handle: jest.fn() }
				}
			])

			expect(randomIntMock).toHaveBeenCalledWith(0, pollIntervalMs)
		} finally {
			await scheduler.onModuleDestroy()
		}
	})
})
