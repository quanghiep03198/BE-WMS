import { IQueryHandler, QueryHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'

import { FALLBACK_VALUE } from '@common/constants'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { GetDeletedEpcSpecsQuery as GetArchivedEpcSpecsQuery } from './get-archived-epc-specs.query'

@QueryHandler(GetArchivedEpcSpecsQuery)
export class GetArchivedEpcSpecsHandler implements IQueryHandler<GetArchivedEpcSpecsQuery> {
	constructor(
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel
	) {}

	public async execute() {
		return await this.finishedGoodsEpcModel
			.aggregateWithDeleted<{
				factory_shoes_style: string
				colorways: Array<{
					color_sn: string
					batches: Array<{ mo_no: string; sizes: Array<string> }>
				}>
			}>([
				{
					$match: {
						scannable: { $ne: null },
						mo_no: { $ne: FALLBACK_VALUE },
						factory_shoes_style: { $ne: FALLBACK_VALUE },
						size_numcode: { $ne: FALLBACK_VALUE },
						$or: [
							// * Đang quét nhưng đã xóa
							{
								deleted: true,
								inbound_times: { $ifNull: ['$inbound_times', 0] }
							},
							// * Chưa xuất
							{
								inbound_times: { $gte: 1 },
								status: FinishedGoodsEpcStatus.IN_STOCK
							}
						]

						// epc: { $regex: VALID_EPC_PATTERN }
					}
				},
				{
					$group: {
						_id: {
							factory_shoes_style: '$factory_shoes_style',
							color_sn: '$color_sn',
							mo_no: '$mo_no',
							size_numcode: '$size_numcode'
						}
					}
				},
				{
					$group: {
						_id: {
							factory_shoes_style: '$_id.factory_shoes_style',
							color_sn: '$_id.color_sn',
							mo_no: '$_id.mo_no'
						},
						sizes: {
							$push: '$_id.size_numcode'
						}
					}
				},
				{
					$group: {
						_id: {
							factory_shoes_style: '$_id.factory_shoes_style',
							color_sn: '$_id.color_sn'
						},
						batches: {
							$push: {
								mo_no: '$_id.mo_no',
								sizes: '$sizes'
							}
						}
					}
				},
				{
					$group: {
						_id: '$_id.factory_shoes_style',
						colorways: {
							$push: {
								color_sn: '$_id.color_sn',
								batches: '$batches'
							}
						}
					}
				},
				{
					$project: {
						_id: 0,
						factory_shoes_style: '$_id',
						colorways: '$colorways'
					}
				}
			])
			.hint('idx_group_mo_style_size')
			.exec()
	}
}
