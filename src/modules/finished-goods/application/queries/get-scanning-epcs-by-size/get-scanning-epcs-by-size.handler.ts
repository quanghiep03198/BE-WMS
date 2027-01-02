import { IQueryHandler, QueryHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'
import { mongo, type FilterQuery } from 'mongoose'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { StockFlow } from '@modules/finished-goods/domain/types'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcDocument,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { GetScanningEpcsBySizeQuery } from './get-scanning-epcs-by-size.query'

@QueryHandler(GetScanningEpcsBySizeQuery)
export class GetScanningEpcsBySizeHandler implements IQueryHandler<GetScanningEpcsBySizeQuery> {
	constructor(
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel
	) {}

	public async execute(query: GetScanningEpcsBySizeQuery) {
		const queryHint: Record<StockFlow, mongo.Hint> = {
			inbound: 'idx_inbound_active',
			outbound: 'idx_outbound_active'
		}

		const filterQuery: FilterQuery<FinishedGoodsEpcDocument> = {
			scannable: true,
			mo_no: query.manufacturingOrder,
			size_numcode: query.sizeNumber,
			status: FinishedGoodsEpcStatus.SCANNING
		}

		if (query.stockFlow === 'inbound' && query.inboundDeviceSerialNumber) {
			filterQuery.inbound_device_sn = { $eq: query.inboundDeviceSerialNumber }
			filterQuery.storage_location = { $eq: null }
			filterQuery.current_station = { $eq: 'WH101' }
		}

		if (query.stockFlow === 'outbound') {
			filterQuery.outbound_at = { $eq: null }
			filterQuery.outbound_device_sn = { $ne: null }
			filterQuery.inbound_at = { $ne: null }
			filterQuery.previous_status = FinishedGoodsEpcStatus.IN_STOCK
			filterQuery.deleted = false
			filterQuery.current_station = { $eq: 'WH103' }
		}

		return await this.finishedGoodsEpcModel
			.find(filterQuery, { _id: 0, epc: 1 }, { lean: true, limit: query.limit ?? 0 })
			.hint(queryHint[query.stockFlow])
	}
}
