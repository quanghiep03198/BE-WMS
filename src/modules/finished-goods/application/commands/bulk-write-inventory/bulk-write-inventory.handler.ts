import { Inject } from '@nestjs/common'
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'
import { type UpdateQuery, type UpdateWithAggregationPipeline } from 'mongoose'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import {
	FINISHED_GOODS_EPC_REPOSITORY,
	IFinishedGoodsEpcRepository
} from '@modules/finished-goods/application/ports/finished-goods-epc.repository.port'
import { FinishedGoodsEpcStatus, WAREHOUSE_STATION } from '@modules/finished-goods/domain/constants'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcDocument,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { BulkWriteInventoryCommand } from './bulk-write-inventory.command'

@CommandHandler(BulkWriteInventoryCommand)
export class BulkWriteInventoryHandler implements ICommandHandler<BulkWriteInventoryCommand, void> {
	constructor(
		@Inject(FINISHED_GOODS_EPC_REPOSITORY) private readonly epcMongoRepository: IFinishedGoodsEpcRepository,
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel
	) {}

	public async execute({ command }: BulkWriteInventoryCommand) {
		const { data, sn } = command.payload

		const scanningEpcs = await this.epcMongoRepository.getEpcsInformation(data.tagList.map((tag) => tag.epc))

		if (scanningEpcs.length === 0) return

		const isScannable: UpdateQuery<FinishedGoodsEpcDocument> | UpdateWithAggregationPipeline = {
			$ne: ['$scannable', false]
		}
		const isScanning: UpdateQuery<FinishedGoodsEpcDocument> | UpdateWithAggregationPipeline = {
			$eq: ['$status', FinishedGoodsEpcStatus.SCANNING]
		}
		const isInbound = command.action === 'inbound'
		const isOutbound = command.action === 'outbound'
		const deviceSerialNumberExpression = sn === undefined ? undefined : { $literal: sn }

		const bulkWriteOptions = scanningEpcs.map((item) => ({
			updateOne: {
				filter: { epc: item.epc },
				update: [
					{
						$set: {
							epc: { $literal: item.epc },
							revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] },
							scannable: { $ifNull: ['$scannable', true] },
							deleted: { $cond: [isScannable, false, '$deleted'] },
							mo_no: { $literal: item.mo_no },
							factory_shoes_style: { $literal: item.factory_shoes_style },
							color_sn: { $literal: item.color_sn },
							size_numcode: { $literal: item.size_numcode },
							last_scanned_at: new Date(),
							factory_code_produce: { $literal: item.factory_code_produce },
							current_station: WAREHOUSE_STATION[command.action],
							inbound_device_sn: isInbound ? deviceSerialNumberExpression : '$inbound_device_sn',
							outbound_device_sn: isOutbound ? deviceSerialNumberExpression : '$outbound_device_sn',
							previous_status: {
								$cond: [
									isScannable,
									{ $cond: [isScanning, '$previous_status', { $ifNull: ['$status', null] }] },
									'$previous_status'
								]
							},
							previous_storage_location: isInbound
								? {
										$cond: [
											isScannable,
											{
												$cond: [
													isScanning,
													'$previous_storage_location',
													{ $ifNull: ['$storage_location', null] }
												]
											},
											'$previous_storage_location'
										]
									}
								: '$storage_location'
						}
					},
					{
						$set: {
							status: { $cond: [isScannable, FinishedGoodsEpcStatus.SCANNING, { $ifNull: ['$status', null] }] },
							storage_location: { $cond: [isScannable, null, '$storage_location'] }
						}
					}
				],
				setDefaultsOnInsert: true,
				upsert: true
			}
		}))

		await this.finishedGoodsEpcModel.bulkWrite(bulkWriteOptions, {
			writeConcern: { w: 'majority' },
			ordered: false,
			timestamps: true
		})
	}
}
