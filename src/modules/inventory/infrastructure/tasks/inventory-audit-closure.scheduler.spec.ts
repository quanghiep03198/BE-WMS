import { Test } from '@nestjs/testing'
import { getLoggerToken } from 'nestjs-pino'

import { InventoryAuditClosureScheduler } from './inventory-audit-closure.scheduler'
import { INVENTORY_AUDIT_REPOSITORY } from './ports/inventory-audit.repository.port'

describe('InventoryAuditClosureScheduler', () => {
	const repository = { runScheduledCheckout: jest.fn() }
	const logger = { error: jest.fn() }
	let scheduler: InventoryAuditClosureScheduler

	beforeEach(async () => {
		jest.resetAllMocks()
		const module = await Test.createTestingModule({
			providers: [
				InventoryAuditClosureScheduler,
				{ provide: INVENTORY_AUDIT_REPOSITORY, useValue: repository },
				{ provide: getLoggerToken(InventoryAuditClosureScheduler.name), useValue: logger }
			]
		}).compile()
		scheduler = module.get(InventoryAuditClosureScheduler)
	})

	it('checks for overdue checkout on application startup', async () => {
		await scheduler.onApplicationBootstrap()

		expect(repository.runScheduledCheckout).toHaveBeenCalledTimes(1)
	})

	it('logs a failed run and retries on the next scheduled invocation', async () => {
		const error = new Error('database unavailable')
		repository.runScheduledCheckout.mockRejectedValueOnce(error).mockResolvedValueOnce(undefined)

		await scheduler.run()
		await scheduler.run()

		expect(logger.error).toHaveBeenCalledWith({ error }, 'Failed to run scheduled inventory checkout')
		expect(repository.runScheduledCheckout).toHaveBeenCalledTimes(2)
	})
})
