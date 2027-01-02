import { IQueryHandler, QueryHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'
import { FilterQuery, mongo } from 'mongoose'

import { MongoQueryBuilder } from '@common/helpers/mongo-query-builder'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { FinishedGoodsEpcStatus, WAREHOUSE_STATION } from '@modules/finished-goods/domain/constants'
import { StockFlow } from '@modules/finished-goods/domain/types'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcDocument,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { GetScanningEpcsQuery } from './get-scanning-epcs.query'

@QueryHandler(GetScanningEpcsQuery)
export class GetScanningEpcsHandler implements IQueryHandler<GetScanningEpcsQuery> {
	constructor(
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel
	) {}

	public async execute({ stockFlow, pagination, filterQuery }: GetScanningEpcsQuery) {
		const respectQueryHint: Record<StockFlow, mongo.Hint> = {
			inbound: 'idx_inbound_active',
			outbound: 'idx_outbound_active'
		}

		const query: FilterQuery<FinishedGoodsEpcDocument> = MongoQueryBuilder.from({
			scannable: true,
			deleted: false,
			current_station: WAREHOUSE_STATION[stockFlow],
			status: FinishedGoodsEpcStatus.SCANNING,
			...filterQuery
		})
			.whereFieldsAreEqual('scannable', 'deleted', 'status', 'current_station')
			.when(stockFlow === 'inbound', (builder) =>
				builder
					.whereFieldsAreEqual('inbound_device_sn', 'mo_no')
					.whereFieldsAreNull('storage_location', 'outbound_at', 'outbound_device_sn')
					.when(typeof filterQuery?.previous_status === 'undefined', (builder) =>
						builder.whereFieldIsNull('previous_status')
					)
					.when(typeof filterQuery?.previous_status === 'string', (builder) =>
						builder.whereEqual('previous_status')
					)
					.omitIf('mo_no', typeof filterQuery.mo_no === 'undefined')
					.omitIf('previous_status', typeof filterQuery.mo_no === 'undefined')
			)
			.when(stockFlow === 'outbound', (builder) =>
				builder
					.whereFieldsAreNull('outbound_at')
					.whereFieldsAreNotNull('outbound_device_sn', 'inbound_at')
					.whereEqual('previous_status', FinishedGoodsEpcStatus.IN_STOCK)
			)
			.build()

		const paginateResult = await this.finishedGoodsEpcModel.paginate(query, {
			sort: { last_scanned_at: -1, epc: 1, mo_no: 1 },
			lean: true,
			page: pagination.page,
			limit: pagination.limit,
			customLabels: { docs: 'data' },
			select: 'epc mo_no previous_status',
			options: {
				readPreference: 'primary' satisfies mongo.ReadPreferenceMode,
				hint: respectQueryHint[stockFlow]
			}
		})

		return {
			data: paginateResult.data as Record<'epc' | 'mo_no', string>[],
			page: paginateResult.page,
			limit: paginateResult.limit,
			hasNextPage: paginateResult.hasNextPage,
			hasPrevPage: paginateResult.hasPrevPage,
			nextPage: paginateResult.nextPage,
			prevPage: paginateResult.prevPage,
			totalDocs: paginateResult.totalDocs,
			totalPages: paginateResult.totalPages
		}
	}
}
