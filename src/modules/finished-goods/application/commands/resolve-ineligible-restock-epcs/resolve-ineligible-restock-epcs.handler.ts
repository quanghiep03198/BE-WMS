import { Inject } from '@nestjs/common'
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'

import {
	FINISHED_GOODS_EPC_REPOSITORY,
	IFinishedGoodsEpcRepository
} from '../../ports/finished-goods-epc.repository.port'
import { ResolveIneligibleRestockEpcsCommand } from './resolve-ineligible-restock-epcs.command'

@CommandHandler(ResolveIneligibleRestockEpcsCommand)
export class ResolveIneligibleRestockEpcsHandler implements ICommandHandler<ResolveIneligibleRestockEpcsCommand> {
	constructor(
		@Inject(FINISHED_GOODS_EPC_REPOSITORY) private readonly finishedGoodsEpcRepository: IFinishedGoodsEpcRepository
	) {}

	async execute(command: ResolveIneligibleRestockEpcsCommand): Promise<void> {
		return await this.finishedGoodsEpcRepository.resolveIneligibleRestockEpcs(
			command.deviceSerialNumber,
			command.manufacturingOrder
		)
	}
}
