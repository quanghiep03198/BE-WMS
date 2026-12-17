import { Command } from '@nestjs/cqrs'

import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { StockFlow } from '@modules/finished-goods/domain/types'

export class DeleteScanningMoCommand extends Command<void> {
	constructor(
		public readonly stockFlow: StockFlow,
		public readonly manufacturingOrder: string,
		public readonly rescannable: boolean,
		public readonly previousStatus?: Nullish<FinishedGoodsEpcStatus>,
		public readonly deviceSerialNumber?: string
	) {
		super()
	}
}
