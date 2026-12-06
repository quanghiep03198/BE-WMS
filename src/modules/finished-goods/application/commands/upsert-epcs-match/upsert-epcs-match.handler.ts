import {
	FINISHED_GOODS_EPC_REPOSITORY,
	IFinishedGoodsEpcRepository
} from '@modules/finished-goods/application/ports/finished-goods-epc.repository.port'
import { UpsertEpcsMatchTransaction } from '@modules/finished-goods/domain/models/upsert-epcs-match-transaction.model'
import { ORDER_REPOSITORY } from '@modules/order/order.constant'
import { IOrderRepository } from '@modules/order/order.repository.interface'
import { Inject, Logger } from '@nestjs/common'
import { CommandHandler, EventPublisher, ICommandHandler } from '@nestjs/cqrs'
import { UpsertEpcsMatchCommand } from './upsert-epcs-match.command'

/**
 * @description Exchange manufacturing order or update manufacturing order details for scanning EPC(s)
 */
@CommandHandler(UpsertEpcsMatchCommand)
export class UpsertEpcsMatchHandler implements ICommandHandler<UpsertEpcsMatchCommand> {
	private readonly logger: Logger = new Logger(UpsertEpcsMatchHandler.name)

	constructor(
		@Inject(FINISHED_GOODS_EPC_REPOSITORY) private readonly epcMongoRepository: IFinishedGoodsEpcRepository,
		private readonly eventPublisher: EventPublisher,
		// @InjectPinoLogger(UpsertEpcsMatchHandler.name) private readonly logger: PinoLogger
		@Inject(ORDER_REPOSITORY) private readonly orderRepository: IOrderRepository
	) {}

	public async execute(command: UpsertEpcsMatchCommand): Promise<void> {
		this.logger.debug(command)

		const { deviceSerialNumber, sourceMo, targetMo, previousStatus, sizeNumber, quantity } = command

		const pendingExchangeEpcs = await this.epcMongoRepository.getPendingExchangeEpcs({
			deviceSerialNumber,
			manufacturingOrder: sourceMo,
			previousStatus,
			sizeNumber,
			quantity
		})
		const targetExchangeMo = await this.orderRepository.getOneRawManufacturingOrder(targetMo)
		const upsertEpcInfoTransaction = new UpsertEpcsMatchTransaction(pendingExchangeEpcs, targetExchangeMo, sizeNumber)
		const tx = upsertEpcInfoTransaction.startTransaction()

		await this.epcMongoRepository.upsertEpcsMatch(tx.getPayload(), false)

		this.eventPublisher.mergeObjectContext(upsertEpcInfoTransaction)
		upsertEpcInfoTransaction.commit()
	}
}
