import { Inject } from '@nestjs/common'
import { CommandHandler, EventPublisher, ICommandHandler } from '@nestjs/cqrs'

import {
	MO_SWAP_UNIT_OF_WORK,
	type IMoSwapUnitOfWork
} from '@modules/finished-goods/application/ports/mo-swap-unit-of-work.port'
import { MoSwapExecutor } from '@modules/finished-goods/application/services/mo-swap-executor'
import { createUpsertMoSyncIntent } from '@modules/finished-goods/application/services/mo-sync-intent'
import {
	UpsertEpcsMatchTransaction,
	type UpsertEpcInformationPayload
} from '@modules/finished-goods/domain/models/upsert-epcs-match-transaction.model'
import { ORDER_REPOSITORY } from '@modules/order/order.constant'
import { IOrderRepository } from '@modules/order/order.repository.interface'
import { UpsertEpcsMatchCommand } from './upsert-epcs-match.command'

@CommandHandler(UpsertEpcsMatchCommand)
export class UpsertEpcsMatchHandler implements ICommandHandler<UpsertEpcsMatchCommand> {
	constructor(
		private readonly eventPublisher: EventPublisher,
		@Inject(MO_SWAP_UNIT_OF_WORK)
		private readonly unitOfWork: IMoSwapUnitOfWork,
		@Inject(ORDER_REPOSITORY)
		private readonly orderRepository: IOrderRepository
	) {}

	public async execute(command: UpsertEpcsMatchCommand): Promise<void> {
		const { deviceSerialNumber, sourceMo, targetMo, previousStatus, sizeNumber, quantity } = command
		const transaction = await new MoSwapExecutor(this.unitOfWork).execute(
			() =>
				this.unitOfWork.loadUpsert({
					deviceSerialNumber,
					sourceMo,
					targetMo,
					previousStatus,
					sizeNumber,
					quantity
				}),
			async ({ candidates, snapshot }) => {
				const target = await this.orderRepository.getOneRawManufacturingOrder(targetMo)
				const pendingEpcs: UpsertEpcInformationPayload = candidates.map(
					({ epc, mo_no, factory_shoes_style, color_sn, size_numcode }) => ({
						epc,
						mo_no,
						factory_shoes_style,
						color_sn,
						size_numcode
					})
				)
				const aggregate = new UpsertEpcsMatchTransaction(pendingEpcs, target, sizeNumber)
				const plan = aggregate.swap(snapshot)

				return {
					plan,
					intent: createUpsertMoSyncIntent(plan, plan.match_payload),
					result: aggregate
				}
			}
		)

		this.eventPublisher.mergeObjectContext(transaction)
		transaction.commit()
	}
}
