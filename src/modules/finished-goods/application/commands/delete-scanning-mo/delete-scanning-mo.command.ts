import { Command } from '@nestjs/cqrs'

import { StockFlow } from '@modules/finished-goods/domain/types'

export class DeleteScanningMoCommand extends Command<void> {
	constructor(
		public readonly stockFlow: StockFlow,
		public readonly manufacturingOrder: string,
		public readonly rescannable: boolean,
		public readonly deviceSerialNumber?: string
	) {
		super()
	}
}
