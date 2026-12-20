import { InventoryClosureStatus } from '@modules/inventory/domain/constants'
import { InventoryAuditRepository } from '../inventory-audit.repository'

it('reads manual checkout statuses with the active transaction session', async () => {
	const transactionSession = { id: 'transaction' }
	const statuses = [InventoryClosureStatus.PENDING]
	const exec = jest.fn().mockResolvedValue(statuses)
	const session = jest.fn().mockReturnValue({ exec })
	const distinct = jest.fn().mockReturnValue({ session, exec })
	const repository: InventoryAuditRepository = Reflect.construct(InventoryAuditRepository, [
		{ tx: transactionSession },
		{ distinct },
		undefined,
		undefined
	])

	await expect(repository.getInventoryAuditClosureStatus('2026-11')).resolves.toEqual(statuses)
	expect(session).toHaveBeenCalledWith(transactionSession)
})
