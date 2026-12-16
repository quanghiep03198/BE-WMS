import { Command } from '@nestjs/cqrs'

import { IDefectiveGoods } from '@modules/defective-goods/domain/interfaces'
import { UpdateInboundStatusDTO } from '../../dto/inoutbound.dto'

export class StockInDefectiveGoodsCommand extends Command<void> {
	constructor(
		public readonly data: UpdateInboundStatusDTO,
		public readonly updatedBy: TObjectId,
		public readonly filters: Partial<IDefectiveGoods> = {},
		public readonly take: number
	) {
		super()
	}
}
