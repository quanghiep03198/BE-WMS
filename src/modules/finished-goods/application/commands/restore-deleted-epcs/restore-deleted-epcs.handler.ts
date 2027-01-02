import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { FinishedGoodsEpcStatus, WAREHOUSE_STATION } from '@modules/finished-goods/domain/constants'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { RestoreDeletedEpcsCommand } from './restore-deleted-epcs.command'

@CommandHandler(RestoreDeletedEpcsCommand)
export class RestoreDeletedEpcsHandler implements ICommandHandler<RestoreDeletedEpcsCommand> {
	constructor(
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel
	) {}

	public async execute({ stockFlow, epcs }: RestoreDeletedEpcsCommand): Promise<void> {
		await this.finishedGoodsEpcModel.updateManyWithDeleted(
			{ epc: { $in: epcs } },
			{
				$set: { deleted: false, scannable: true, status: FinishedGoodsEpcStatus.SCANNING },
				current_station: WAREHOUSE_STATION[stockFlow],
				$inc: { revision: 1 }
			},
			{ writeConcern: { w: 'majority' } }
		)
	}
}
