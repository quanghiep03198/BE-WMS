import { IQueryHandler, QueryHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'
import { omitBy } from 'lodash'
import { mongo } from 'mongoose'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import { MongoQueryBuilder } from '@common/helpers/mongo-query-builder'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { StockFlow } from '@modules/finished-goods/domain/types'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { RetriveArchivedEpcsQuery } from './retrive-archived-epcs.query'

@QueryHandler(RetriveArchivedEpcsQuery)
export class RetriveArchivedEpcsHandler implements IQueryHandler<RetriveArchivedEpcsQuery> {
	constructor(
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel,
		@InjectPinoLogger(RetriveArchivedEpcsHandler.name) private readonly logger: PinoLogger
	) {}

	public async execute({ stockFlow, filterQuery, pagination }: RetriveArchivedEpcsQuery) {
		const queryHint: Record<StockFlow, mongo.Hint> = {
			inbound: 'idx_specs_inbound',
			outbound: 'idx_specs_outbound'
		}

		const query = MongoQueryBuilder.from(omitBy(filterQuery, (value) => value === ''))
			.whereFieldsAreEqual('scannable', 'mo_no', 'factory_shoes_style', 'size_numcode')
			.whereLike('epc')
			.whereFieldIsNull('current_station')
			.when(stockFlow === 'inbound', (builder) =>
				builder
					.whereEqual('deleted')
					.whereIn('inbound_times', [0, null])
					.whereFieldsAreNull('inbound_at', 'previous_status', 'storage_location')
					.whereFieldIsNotNull('inbound_device_sn')
			)
			.when(stockFlow === 'outbound', (builder) => {
				return builder
					.whereEqual('status', FinishedGoodsEpcStatus.IN_STOCK)
					.whereGreaterOrEqual('inbound_times', 1)
					.whereFieldsAreNull('outbound_at', 'po')
					.whereFieldsAreNotNull('inbound_at', 'storage_location')
			})
			.build()

		console.log(query)

		return await this.finishedGoodsEpcModel.paginate(query, {
			page: pagination.page,
			limit: pagination.limit,
			customLabels: { docs: 'data' },
			customFind: 'findWithDeleted',
			lean: true,
			useCustomCountFn: async () => {
				return await this.finishedGoodsEpcModel.countDocumentsWithDeleted(query, { hint: queryHint[stockFlow] })
			},
			projection: {
				_id: 0,
				epc: 1,
				mo_no: 1,
				scannable: 1,
				factory_shoes_style: 1,
				color_sn: 1,
				size_numcode: 1,
				outbound_scanned: {
					$ne: [{ $ifNull: ['$outbound_device_sn', null] }, null]
				}
			},
			options: {
				hint: queryHint[stockFlow]
			}
		})
	}
}
