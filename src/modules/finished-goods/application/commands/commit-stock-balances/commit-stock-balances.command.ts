import { Command } from '@nestjs/cqrs'

import { StockFlow } from '@modules/finished-goods/domain/types'
import { ElectronicProductCode } from '@modules/finished-goods/domain/value-objects/epc.vo'

export class CommitStockBalancesCommand extends Command<void> {
	constructor(
		public readonly pendingCommitEpcs: Array<ElectronicProductCode>,
		public readonly stockFlow: StockFlow
	) {
		super()
	}
}
