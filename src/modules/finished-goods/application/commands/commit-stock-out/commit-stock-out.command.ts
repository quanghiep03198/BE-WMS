import { Command } from '@nestjs/cqrs'

import { ElectronicProductCode } from '@modules/finished-goods/domain/value-objects/epc.vo'

export class CommitStockOutCommand extends Command<void> {
	constructor(public readonly pendingStockOutEpcs: Array<ElectronicProductCode>) {
		super()
	}
}
