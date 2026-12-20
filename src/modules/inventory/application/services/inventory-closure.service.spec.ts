import { ManualCheckoutRequiresRollbackException } from '../../domain/exceptions'
import { IInventoryClosureRepository } from '../ports/inventory-closure.repository.port'
import { InventoryClosureService } from './inventory-closure.service'

it('does not write checkout records when day-two review has not been rolled back', async () => {
	const persistCheckout = jest.fn()
	const store: IInventoryClosureRepository = {
		withClosureLock: async <T>(run: (owner: string) => Promise<T>) => run('owner'),
		withClosureTransaction: async <T>(run: () => Promise<T>) => run(),
		prepareClosure: jest.fn().mockResolvedValue(undefined),
		getInventoryAuditClosureStatus: jest.fn(),
		getClosureState: jest.fn().mockResolvedValue(null),
		persistCheckout,
		findOldestPendingMonth: jest.fn(),
		hasEarlierPendingMonth: jest.fn(),
		getClosureRecords: jest.fn(),
		getCheckoutSources: jest.fn(),
		getRollbackSnapshots: jest.fn(),
		persistRollback: jest.fn(),
		fenceClosureLock: jest.fn()
	}
	const service = new InventoryClosureService(store)
	jest.useFakeTimers().setSystemTime(new Date(2026, 11, 2, 12))
	try {
		await expect(service.checkoutInventoryAudit('2026-11')).rejects.toBeInstanceOf(
			ManualCheckoutRequiresRollbackException
		)
		expect(persistCheckout).not.toHaveBeenCalled()
	} finally {
		jest.useRealTimers()
	}
})
