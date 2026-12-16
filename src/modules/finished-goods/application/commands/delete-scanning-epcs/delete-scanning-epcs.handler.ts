import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { DeleteScanningEpcsCommand } from './delete-scanning-epcs.command'

@CommandHandler(DeleteScanningEpcsCommand)
export class DeleteScanningEpcsHandler implements ICommandHandler<DeleteScanningEpcsCommand> {
	constructor(
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel
	) {}

	public async execute({ pendingDeleteEpcs, rescannable }: DeleteScanningEpcsCommand) {
		await this.finishedGoodsEpcModel
			.updateMany({ epc: { $in: pendingDeleteEpcs } }, [
				{
					$set: {
						deleted: true,
						scannable: rescannable,
						status: '$previous_status',
						storage_location: '$previous_storage_location',
						revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
					}
				}
			])
			.exec()
	}
}
