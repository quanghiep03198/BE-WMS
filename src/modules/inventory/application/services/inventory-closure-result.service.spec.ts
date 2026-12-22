import { InventoryClosureStatus } from '../../domain/constants'
import {
	AlreadyCheckedOutException,
	CheckoutNotAvailableException,
	CheckoutTimeNotElapsedException
} from '../../domain/exceptions'
import { CheckoutInventoryRecord } from '../../domain/models/checkout-inventory-audit.model'
import { IInventoryClosureRepository } from '../ports/inventory-closure.repository.port'
import { InventoryClosureService } from './inventory-closure.service'

describe('inventory closure checkout result', () => {
	const month = '2026-11'
	let repository: IInventoryClosureRepository
	let service: InventoryClosureService

	beforeEach(() => {
		jest.useFakeTimers().setSystemTime(new Date(2026, 11, 2, 12))
		repository = {
			withClosureLock: async (run) => run('owner'),
			withClosureTransaction: async (run) => run(),
			prepareClosure: jest.fn().mockResolvedValue(undefined),
			getInventoryAuditClosureStatus: jest.fn().mockResolvedValue([InventoryClosureStatus.PENDING]),
			getClosureState: jest.fn().mockResolvedValue(null),
			findOldestPendingMonth: jest.fn(),
			hasEarlierPendingMonth: jest.fn().mockResolvedValue(false),
			getClosureRecords: jest.fn().mockResolvedValue([]),
			getCheckoutSources: jest.fn().mockResolvedValue({
				orders: [],
				dailyStock: [],
				previousShipping: [],
				currentShipping: []
			}),
			getRollbackSnapshots: jest.fn().mockResolvedValue([]),
			persistRollback: jest.fn(),
			persistCheckout: jest.fn().mockResolvedValue(undefined),
			fenceClosureLock: jest.fn().mockResolvedValue(undefined)
		}
		service = new InventoryClosureService(repository)
	})

	afterEach(() => {
		jest.useRealTimers()
	})

	it('reports no checkout when automatic closure is paused for rollback', async () => {
		jest.mocked(repository.getClosureState).mockResolvedValue({ rollback_month: month })

		await expect(service.checkoutInventoryAudit(month, 'automatic')).resolves.toEqual({ executed: false, month })
		expect(repository.persistCheckout).not.toHaveBeenCalled()
	})

	it('reports no checkout when no records need automatic closure', async () => {
		await expect(service.checkoutInventoryAudit(month, 'automatic')).resolves.toEqual({ executed: false, month })
		expect(repository.persistCheckout).not.toHaveBeenCalled()
	})

	it('reports checkout after records are persisted and the lock is fenced', async () => {
		jest.mocked(repository.getClosureState).mockResolvedValue({ rollback_month: month })
		const previous: CheckoutInventoryRecord = {
			mo_no: 'MO-1',
			year_month: month,
			inventory_closure_status: 'pending',
			size_ledger: {}
		}
		jest.mocked(repository.getClosureRecords).mockResolvedValueOnce([previous]).mockResolvedValueOnce([])

		await expect(service.checkoutInventoryAudit(month)).resolves.toEqual({ executed: true, month })
		expect(repository.persistCheckout).toHaveBeenCalledTimes(1)
		expect(repository.fenceClosureLock).toHaveBeenCalledWith('owner')
	})

	it('propagates failure when the transaction cannot commit', async () => {
		jest.mocked(repository.getClosureState).mockResolvedValue({ rollback_month: month })
		const previous: CheckoutInventoryRecord = {
			mo_no: 'MO-1',
			year_month: month,
			inventory_closure_status: 'pending',
			size_ledger: {}
		}
		jest.mocked(repository.getClosureRecords).mockResolvedValueOnce([previous]).mockResolvedValueOnce([])
		const failure = new Error('transaction commit failed')
		repository.withClosureTransaction = async (run) => {
			await run()
			throw failure
		}

		await expect(service.checkoutInventoryAudit(month)).rejects.toBe(failure)
	})

	it('propagates persistence errors without fencing the lock', async () => {
		jest.mocked(repository.getClosureState).mockResolvedValue({ rollback_month: month })
		const previous: CheckoutInventoryRecord = {
			mo_no: 'MO-1',
			year_month: month,
			inventory_closure_status: 'pending',
			size_ledger: {}
		}
		jest.mocked(repository.getClosureRecords).mockResolvedValueOnce([previous]).mockResolvedValueOnce([])
		const failure = new Error('persistence failed')
		jest.mocked(repository.persistCheckout).mockRejectedValue(failure)

		await expect(service.checkoutInventoryAudit(month)).rejects.toBe(failure)
		expect(repository.fenceClosureLock).not.toHaveBeenCalled()
	})

	it('rejects manual checkout outside the permitted month', async () => {
		await expect(service.checkoutInventoryAudit('2026-10')).rejects.toBeInstanceOf(CheckoutNotAvailableException)
		expect(repository.persistCheckout).not.toHaveBeenCalled()
	})

	it('checks the manual command status inside the closure transaction', async () => {
		jest.mocked(repository.getClosureState).mockResolvedValue({ rollback_month: month })
		let inTransaction = false
		repository.withClosureTransaction = async (run) => {
			inTransaction = true
			try {
				return await run()
			} finally {
				inTransaction = false
			}
		}
		jest.mocked(repository.getInventoryAuditClosureStatus).mockImplementation(async () => {
			expect(inTransaction).toBe(true)
			return [InventoryClosureStatus.PENDING]
		})
		jest
			.mocked(repository.getClosureRecords)
			.mockResolvedValueOnce([
				{ mo_no: 'MO-1', year_month: month, inventory_closure_status: 'pending', size_ledger: {} }
			])

		await expect(service.checkoutManualInventoryAudit(month)).resolves.toEqual({ executed: true, month })
	})

	it.each([{ statuses: [] }, { statuses: [InventoryClosureStatus.COMPLETED] }])(
		'preserves the manual command rejection for fully completed or empty statuses',
		async ({ statuses }) => {
			jest.mocked(repository.getInventoryAuditClosureStatus).mockResolvedValue(statuses)

			await expect(service.checkoutManualInventoryAudit(month)).rejects.toBeInstanceOf(AlreadyCheckedOutException)
			expect(repository.persistCheckout).not.toHaveBeenCalled()
		}
	)

	it('preserves the manual command rejection for a month outside the previous month', async () => {
		await expect(service.checkoutManualInventoryAudit('2026-10')).rejects.toBeInstanceOf(
			CheckoutTimeNotElapsedException
		)
		expect(repository.persistCheckout).not.toHaveBeenCalled()
	})
})
