import { Command } from '@nestjs/cqrs'

import { StockFlow } from '@modules/finished-goods/domain/types'

export class RestoreDeletedEpcsCommand extends Command<void> {
	constructor(
		public readonly stockFlow: StockFlow,
		public readonly epcs: string[]
	) {
		super()
	}
}
