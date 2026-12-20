import { CommandHandler, EventBus, ICommandHandler } from '@nestjs/cqrs'

import { CheckedOutInventoryEvent } from '@modules/inventory/domain/events/checked-out-inventory/checked-out-inventory.event'
import { InventoryClosureService } from '../../services/inventory-closure.service'
import { CheckoutInventoryAuditCommand } from './checkout-inventory-audit.command'

/** Coordinates manual checkout and publishes its completion event after commit. */
@CommandHandler(CheckoutInventoryAuditCommand)
export class CheckoutInventoryAuditHandler implements ICommandHandler<CheckoutInventoryAuditCommand> {
	constructor(
		private readonly closureService: InventoryClosureService,
		private readonly eventBus: EventBus
	) {}

	/** Publishes a completion event only when the manual checkout was performed. */
	public async execute(command: CheckoutInventoryAuditCommand): Promise<void> {
		const result = await this.closureService.checkoutManualInventoryAudit(command.month)
		if (result.executed) this.eventBus.publish(new CheckedOutInventoryEvent(result.month))
	}
}
