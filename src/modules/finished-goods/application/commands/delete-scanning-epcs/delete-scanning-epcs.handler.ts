import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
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
			.updateMany(
				{
					scannable: true,
					deleted: false,
					status: FinishedGoodsEpcStatus.SCANNING,
					epc: { $in: pendingDeleteEpcs }
				},
				[
					{
						$set: {
							deleted: {
								$cond: [{ $eq: ['$previous_status', FinishedGoodsEpcStatus.IN_STOCK] }, '$deleted', true]
							},
							scannable: {
								$cond: [
									{ $eq: ['$previous_status', FinishedGoodsEpcStatus.IN_STOCK] },
									'$scannable',
									rescannable
								]
							},
							status: { $ifNull: ['$previous_status', null] },
							storage_location: '$previous_storage_location',
							outbound_device_sn: {
								$cond: [{ $ne: ['$outbound_device_sn', null] }, null, '$outbound_device_sn']
							},
							revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
						}
					}
				]
			)
			.exec()
	}
}
