import type { InventoryClosureService } from '../../services/inventory-closure.service'
import { RollbackCheckoutInventoryAuditCommand } from './rollback-checkout-inventory-audit.command'
import { RollbackCheckoutInventoryAuditHandler } from './rollback-checkout-inventory-audit.handler'

it('rolls back the month requested by the caller', async () => {
	const rollbackCheckoutInventoryAudit = jest.fn()
	const handler = new RollbackCheckoutInventoryAuditHandler({
		rollbackCheckoutInventoryAudit
	} as InventoryClosureService)

	await handler.execute(new RollbackCheckoutInventoryAuditCommand('2026-11'))

	expect(rollbackCheckoutInventoryAudit).toHaveBeenCalledWith('2026-11')
})
