import { Inject } from '@nestjs/common'
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'

import {
	IInventoryReconciliationAuditRepository,
	INVENTORY_RECONCILIATION_AUDIT_REPOSITORY
} from '../../ports/inventory-reconciliation-audit.repository.port'
import { ReconcileInventorySupplementalQtyCommand } from './reconcile-inventory-supplemental-qty.command'

@CommandHandler(ReconcileInventorySupplementalQtyCommand)
export class ReconcileInventorySupplementalQtyHandler implements ICommandHandler<ReconcileInventorySupplementalQtyCommand> {
	constructor(
		@Inject(INVENTORY_RECONCILIATION_AUDIT_REPOSITORY)
		private readonly inventoryReconciliationAuditRepository: IInventoryReconciliationAuditRepository
	) {}

	async execute(command: ReconcileInventorySupplementalQtyCommand) {
		return await this.inventoryReconciliationAuditRepository.updateInventorySupplementalQty(
			command.yearMonth,
			command.manufacturingOrder,
			command.update,
			command.updatedBy
		)
	}
}
