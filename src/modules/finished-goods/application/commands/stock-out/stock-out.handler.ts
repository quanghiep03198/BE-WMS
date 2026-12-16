import { Inject } from '@nestjs/common'
import { CommandHandler, EventPublisher, ICommandHandler } from '@nestjs/cqrs'

import {
	FINISHED_GOODS_EPC_REPOSITORY,
	IFinishedGoodsEpcRepository
} from '@modules/finished-goods/application/ports/finished-goods-epc.repository.port'
import {
	IShippingProgressRepository,
	SHIPPING_PROGRESS_REPOSITORY
} from '@modules/finished-goods/application/ports/shipping-progress.repository.port'
import {
	IStockTransactionIdGenerator,
	STOCK_TRANSACTION_ID_GENERATOR
} from '@modules/finished-goods/application/ports/stock-transaction-id-generator.port'
import {
	IStockTransactionRepository,
	STOCK_TX_REPOSITORY
} from '@modules/finished-goods/application/ports/stock-transaction.repository.port'
import { StockOutTransaction } from '@modules/finished-goods/domain/models/stock-out-transaction.model'
import { ORDER_REPOSITORY } from '@modules/order/order.constant'
import { IOrderRepository } from '@modules/order/order.repository.interface'
import { StockOutCommand } from './stock-out.command'

@CommandHandler(StockOutCommand)
export class StockOutHandler implements ICommandHandler<StockOutCommand> {
	constructor(
		@Inject(FINISHED_GOODS_EPC_REPOSITORY) private readonly epcMongoRepository: IFinishedGoodsEpcRepository,
		@Inject(ORDER_REPOSITORY)
		private readonly orderRepository: IOrderRepository,
		@Inject(SHIPPING_PROGRESS_REPOSITORY)
		private readonly shippingProgressMongoRepository: IShippingProgressRepository,
		@Inject(STOCK_TX_REPOSITORY)
		private readonly stockTransactionMongoRepository: IStockTransactionRepository,
		private readonly eventPublisher: EventPublisher,
		@Inject(STOCK_TRANSACTION_ID_GENERATOR)
		private readonly transactionIdGenerator: IStockTransactionIdGenerator
	) {}

	public async execute({ manufacturingOrders, purchaseOrder, sizes }: StockOutCommand): Promise<void> {
		const pendingOutboundEpcs = await this.epcMongoRepository.getEligibleStockOutEpcs(
			purchaseOrder,
			manufacturingOrders,
			sizes
		)
		const moInventories = await this.getManufacturingOrderInventories(manufacturingOrders)
		const outboundProgress = await this.shippingProgressMongoRepository.getPoOutboundProgress(purchaseOrder)
		const id = await this.transactionIdGenerator.nextId('stock_out')
		const stockOutTransaction = new StockOutTransaction(id, pendingOutboundEpcs, moInventories, outboundProgress)
		const transactionId = stockOutTransaction.stockOut()
		await this.stockTransactionMongoRepository.stockOut(transactionId, purchaseOrder, pendingOutboundEpcs)
		this.eventPublisher.mergeObjectContext(stockOutTransaction)
		stockOutTransaction.commit()
	}

	private async getManufacturingOrderInventories(manufacturingOrders: string | string[]) {
		const orders = Array.isArray(manufacturingOrders) ? manufacturingOrders : [manufacturingOrders]

		return (
			await Promise.all(orders.map(async (m) => await this.orderRepository.getManufacturingOrderInventory(m)))
		).flat()
	}
}
