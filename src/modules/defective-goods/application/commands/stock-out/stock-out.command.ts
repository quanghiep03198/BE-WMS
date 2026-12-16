import { Command } from '@nestjs/cqrs'

import { IDefectiveGoods } from '@modules/defective-goods/domain/interfaces'
import { UpdateOutboundStatusDTO } from '../../dto/inoutbound.dto'

export class StockOutDefectiveGoodsCommand extends Command<void> {
	constructor(
		public readonly data: UpdateOutboundStatusDTO,
		public readonly updatedBy: TObjectId,
		public readonly filters: Partial<IDefectiveGoods> = {},
		public readonly take?: number
	) {
		super()
	}
}
