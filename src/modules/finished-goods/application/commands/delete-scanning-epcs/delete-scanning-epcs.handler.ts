import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'

import { FALLBACK_VALUE } from '@common/constants'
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
		const selection = {
			scannable: true,
			deleted: false,
			status: FinishedGoodsEpcStatus.SCANNING,
			epc: { $in: pendingDeleteEpcs }
		}

		// * Unknown EPCs that were never booked are discarded; booked ones are reverted below
		await this.finishedGoodsEpcModel.deleteMany({ ...selection, mo_no: FALLBACK_VALUE, previous_status: null })

		await this.finishedGoodsEpcModel.updateMany(selection, [
			{
				$set: {
					deleted: {
						$cond: [{ $eq: ['$previous_status', FinishedGoodsEpcStatus.IN_STOCK] }, '$deleted', true]
					},
					scannable: {
						$cond: [{ $eq: ['$previous_status', FinishedGoodsEpcStatus.IN_STOCK] }, '$scannable', rescannable]
					},
					status: { $ifNull: ['$previous_status', null] },
					storage_location: '$previous_storage_location',
					current_station: null,
					revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
				}
			}
		])
	}
}
