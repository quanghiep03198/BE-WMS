import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'

import { InventoryClosureService } from '../../services/inventory-closure.service'
import { RollbackCheckoutInventoryAuditCommand } from './rollback-checkout-inventory-audit.command'

@CommandHandler(RollbackCheckoutInventoryAuditCommand)
export class RollbackCheckoutInventoryAuditHandler implements ICommandHandler<RollbackCheckoutInventoryAuditCommand> {
	constructor(private readonly closureService: InventoryClosureService) {}

	public async execute(command: RollbackCheckoutInventoryAuditCommand): Promise<void> {
		await this.closureService.rollbackCheckoutInventoryAudit(command.month)
	}
}
