import { IQuery } from '@nestjs/cqrs'

import { StockFlow } from '@modules/finished-goods/domain/types'

export class GetScanningMosQuery implements IQuery {
	constructor(
		public readonly stockFlow: StockFlow,
		public readonly deviceSerialNumber?: string
	) {}
}
