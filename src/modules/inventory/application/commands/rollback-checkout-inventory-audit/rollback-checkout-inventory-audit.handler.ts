import { Inject } from '@nestjs/common'
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'

import { IInventoryAuditRepository, INVENTORY_AUDIT_REPOSITORY } from '../../ports/inventory-audit.repository.port'
import { RollbackCheckoutInventoryAuditCommand } from './rollback-checkout-inventory-audit.command'

@CommandHandler(RollbackCheckoutInventoryAuditCommand)
export class RollbackCheckoutInventoryAuditHandler implements ICommandHandler<RollbackCheckoutInventoryAuditCommand> {
	constructor(
		@Inject(INVENTORY_AUDIT_REPOSITORY) private readonly inventoryAuditRepository: IInventoryAuditRepository
	) {}

	public async execute(command: RollbackCheckoutInventoryAuditCommand): Promise<void> {
		await this.inventoryAuditRepository.rollbackCheckoutInventoryAudit(command.month)
	}
}
