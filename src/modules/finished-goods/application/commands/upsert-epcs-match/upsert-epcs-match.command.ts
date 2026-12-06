import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { Command } from '@nestjs/cqrs'

export class UpsertEpcsMatchCommand extends Command<void> {
	constructor(
		public readonly deviceSerialNumber: string,
		public readonly sourceMo: string,
		public readonly targetMo: string,
		public readonly previousStatus: Nullish<FinishedGoodsEpcStatus>,
		public readonly sizeNumber: string,
		public readonly quantity: number
	) {
		super()
	}
}
