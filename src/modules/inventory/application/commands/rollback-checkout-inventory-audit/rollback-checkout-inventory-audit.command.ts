import { Command } from '@nestjs/cqrs'

export class RollbackCheckoutInventoryAuditCommand extends Command<void> {
	constructor(public readonly month: string) {
		super()
	}
}
