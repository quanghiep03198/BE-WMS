import { IQuery } from '@nestjs/cqrs'

import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { StockFlow } from '@modules/finished-goods/domain/types'

export class GetScanningEpcsQuery implements IQuery {
	constructor(
		public readonly stockFlow: StockFlow,
		public readonly pagination: {
			page: number
			limit: number
		},
		public readonly filterQuery: {
			mo_no?: string
			previous_status?: FinishedGoodsEpcStatus
			inbound_device_sn?: string
			outbound_device_sn?: string
			storage_location?: string
			inbound_at?: null
			outbound_at?: null
		}
	) {}
}
