import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'
import { FilterQuery } from 'mongoose'

import { FALLBACK_VALUE } from '@common/constants'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { FinishedGoodsEpcStatus, WAREHOUSE_STATION } from '@modules/finished-goods/domain/constants'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcDocument,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { DeleteScanningMoCommand } from './delete-scanning-mo.command'

@CommandHandler(DeleteScanningMoCommand)
export class DeleteScanningMoHandler implements ICommandHandler<DeleteScanningMoCommand> {
	constructor(
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel
	) {}

	public async execute(command: DeleteScanningMoCommand): Promise<void> {
		const { stockFlow, manufacturingOrder, rescannable, deviceSerialNumber, previousStatus } = command

		if (manufacturingOrder === FALLBACK_VALUE) {
			// * Unknown EPCs that were never booked are discarded; booked ones are reverted below
			await this.finishedGoodsEpcModel.deleteMany({
				scannable: true,
				status: FinishedGoodsEpcStatus.SCANNING,
				current_station: WAREHOUSE_STATION[stockFlow],
				mo_no: manufacturingOrder,
				previous_status: null,
				...(deviceSerialNumber && { inbound_device_sn: deviceSerialNumber })
			})
		}

		const filterQuery: FilterQuery<FinishedGoodsEpcDocument> = {
			mo_no: manufacturingOrder,
			current_station: WAREHOUSE_STATION[stockFlow]
		}

		if (stockFlow === 'inbound' && deviceSerialNumber) {
			filterQuery.inbound_device_sn = { $eq: deviceSerialNumber }
			filterQuery.outbound_at = { $eq: null }
			filterQuery.previous_status = { $eq: previousStatus || null }
		}

		if (stockFlow === 'outbound') {
			filterQuery.outbound_device_sn = { $ne: null }
			filterQuery.outbound_at = { $eq: null }
			filterQuery.previous_status = { $eq: FinishedGoodsEpcStatus.IN_STOCK }
		}

		await this.finishedGoodsEpcModel
			.updateMany(
				{ ...filterQuery, scannable: true, deleted: false, status: FinishedGoodsEpcStatus.SCANNING },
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
							current_station: null,
							storage_location: '$previous_storage_location',
							revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
						}
					}
				],
				{
					overwriteImmutable: true
				}
			)
			.exec()
	}
}
