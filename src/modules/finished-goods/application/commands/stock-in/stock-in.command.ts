import { Command } from '@nestjs/cqrs'

import { StockAction, StockTransactionPurpose } from '@modules/finished-goods/domain/constants'

export class StockInCommand extends Command<void> {
	constructor(
		public readonly command: {
			mo_no: string
			inbound_device_sn: string
			action: StockAction
			purpose: StockTransactionPurpose
			assembly_line: string
			warehouse: string
			storage_location: string
			quantity: number
			factory_code_produce: string
			username: string
			display_name: string
		}
	) {
		super()
	}
}
