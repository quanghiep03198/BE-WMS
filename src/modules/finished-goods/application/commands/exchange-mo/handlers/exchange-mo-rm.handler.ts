import { Inject } from '@nestjs/common'
import { CommandHandler, EventPublisher, ICommandHandler } from '@nestjs/cqrs'

import {
	MO_SWAP_UNIT_OF_WORK,
	type IMoSwapUnitOfWork
} from '@modules/finished-goods/application/ports/mo-swap-unit-of-work.port'
import { MoSwapExecutor } from '@modules/finished-goods/application/services/mo-swap-executor'
import { createExchangeMoSyncIntent } from '@modules/finished-goods/application/services/mo-sync-intent'
import { MoExchangeTransaction } from '@modules/finished-goods/domain/models/mo-exchange-transaction.model'
import { SizeNumber } from '@modules/finished-goods/domain/value-objects/size-number.vo'
import { ORDER_REPOSITORY } from '@modules/order/order.constant'
import { IOrderRepository } from '@modules/order/order.repository.interface'
import { ExchangeMoRmCommand } from '../impl/exchange-mo-rm.command'

@CommandHandler(ExchangeMoRmCommand)
export class ExchangeMoRmHandler implements ICommandHandler<ExchangeMoRmCommand> {
	constructor(
		@Inject(MO_SWAP_UNIT_OF_WORK) private readonly unitOfWork: IMoSwapUnitOfWork,
		@Inject(ORDER_REPOSITORY) private readonly orderRepository: IOrderRepository,
		private readonly eventPublisher: EventPublisher
	) {}

	public async execute({ deviceSerialNumber, sourceMos, targetMo }: ExchangeMoRmCommand): Promise<void> {
		const transaction = await new MoSwapExecutor(this.unitOfWork).execute(
			() => this.unitOfWork.loadExchange({ deviceSerialNumber, sourceMos, targetMo }),
			async ({ candidates, snapshot }) => {
				const target = await this.orderRepository.getOneRawManufacturingOrder(targetMo)
				const aggregate = MoExchangeTransaction.fromSnapshot(candidates, {
					...target,
					sizes: target.sizes.map(({ size_numcode }) => new SizeNumber(size_numcode))
				})
				const plan = aggregate.swap(snapshot)

				return {
					plan,
					intent: createExchangeMoSyncIntent(plan),
					result: aggregate
				}
			}
		)

		this.eventPublisher.mergeObjectContext(transaction)
		transaction.commit()
	}
}
