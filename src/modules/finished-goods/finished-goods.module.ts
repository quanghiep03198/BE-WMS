import { DATA_SOURCE_DATA_LAKE, DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { DepartmentModule } from '@modules/department/department.module'
import { InventoryModule } from '@modules/inventory/inventory.module'
import { OrderModule } from '@modules/order/order.module'
import { RFIDDeviceModule } from '@modules/rfid-device/rfid-device.module'
import { WarehouseModule } from '@modules/warehouse/warehouse.module'
import { BullModule } from '@nestjs/bullmq'
import { forwardRef, Module, OnModuleInit } from '@nestjs/common'
import { InjectModel, MongooseModule } from '@nestjs/mongoose'
import { TypeOrmModule } from '@nestjs/typeorm'
import { InjectRedisClient } from '@redis/decorators'
import Redis from 'ioredis'
import { PinoLogger } from 'nestjs-pino'
import { PurchaseOrder } from '../order/schemas/purchase-order.schema'
import { ThirdPartyApiModule } from '../third-party-api/third-party-api.module'
import { FinishedGoodsCommandHandlers } from './application/commands'
import { FINISHED_GOODS_RMDBS_REPOSITORY } from './application/ports/finished-goods-audit.repository.port'
import { FINISHED_GOODS_EPC_REPOSITORY } from './application/ports/finished-goods-epc.repository.port'
import { INVENTORY_LEDGER_REPOSITORY } from './application/ports/inventory-ledger.repository.port'
import { MO_SWAP_UNIT_OF_WORK } from './application/ports/mo-swap-unit-of-work.port'
import { MO_SYNC_CDC_RECEIPTS } from './application/ports/mo-sync-cdc-receipt.port'
import { SHIPPING_PROGRESS_REPOSITORY } from './application/ports/shipping-progress.repository.port'
import { STOCK_TRANSACTION_ID_GENERATOR } from './application/ports/stock-transaction-id-generator.port'
import { STOCK_TX_REPOSITORY } from './application/ports/stock-transaction.repository.port'
import { FinishedGoodsQueryHandlers } from './application/queries'
import { FinishedGoodsSagas } from './application/sagas'
import { MoSyncCdcRecovery } from './application/services/mo-sync-cdc-recovery'
import { FinishedGoodsEventHandlers } from './domain/events'
import { MONGO_EPC_CHANGE_STREAM_FACTORY } from './domain/interfaces/epc-change-stream.factory.interface'
import { FinishedGoodsCdcHandlers } from './infrastructure/cdc'
import { MongoEpcChangeStreamFactory } from './infrastructure/persistence/mongodb/epc-change-stream.factory'
import { FinishedGoodsEpcRepository } from './infrastructure/persistence/mongodb/repositories/finished-goods-epc.repository'
import { InventoryLedgerRepository } from './infrastructure/persistence/mongodb/repositories/inventory-ledger.repository'
import { ManufacturingOrderExchangeLedgerRepository } from './infrastructure/persistence/mongodb/repositories/manufacturing-order-exchange-ledger.repository'
import { MoSwapUnitOfWorkRepository } from './infrastructure/persistence/mongodb/repositories/mo-swap-unit-of-work.repository'
import { MoSyncCdcReceiptRepository } from './infrastructure/persistence/mongodb/repositories/mo-sync-cdc-receipt.repository'
import { MoSyncOutboxRepository } from './infrastructure/persistence/mongodb/repositories/mo-sync-outbox.repository'
import { ShippingProgressMongoRepository } from './infrastructure/persistence/mongodb/repositories/shipping-progress-mongo.repository'
import {
	StockHistoryOutboxRepository,
	StockHistoryOutboxWorker
} from './infrastructure/persistence/mongodb/repositories/stock-history-outbox.repository'
import { StockTransactionIdMongoGenerator } from './infrastructure/persistence/mongodb/repositories/stock-transaction-id-mongo.generator'
import { StockTransactionMongoRepository } from './infrastructure/persistence/mongodb/repositories/stock-transaction-mongo.repository'
import {
	DAILY_MO_INVENTORY_LEDGER_COLLECTION,
	DailyMoInventoryLedger,
	DailyMoInventoryLedgerModel,
	DailyMoInventoryLedgerSchema
} from './infrastructure/persistence/mongodb/schemas/daily-mo-inventory-ledger.schema'
import {
	DAILY_PO_SHIPPING_PROGRESS_COLLECTION,
	DailyPoShippingProgress,
	DailyPoShippingProgressModel,
	DailyPoShippingProgressSchema
} from './infrastructure/persistence/mongodb/schemas/daily-po-shipping-progress.schema'
import {
	FINISHED_GOODS_EPCS_MATCH_COLLECTION,
	FinishedGoodsEpcMatch,
	FinishedGoodsEpcMatchModel,
	FinishedGoodsEpcMatchSchema
} from './infrastructure/persistence/mongodb/schemas/epc-match.schema'
import {
	FINISHED_GOODS_EPCS_COLLECTION,
	FinishedGoodsEpc,
	FinishedGoodsEpcModel,
	FinishedGoodsEpcSchema
} from './infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { MoSyncOutbox, MoSyncOutboxSchema } from './infrastructure/persistence/mongodb/schemas/mo-sync-outbox.schema'
import {
	StockHistoryOutbox,
	StockHistoryOutboxSchema
} from './infrastructure/persistence/mongodb/schemas/stock-history-outbox.schema'
import {
	STOCK_TRANSACTION_SEQUENCE_COLLECTION,
	StockTransactionSequence,
	StockTransactionSequenceSchema
} from './infrastructure/persistence/mongodb/schemas/stock-transaction-sequence.schema'
import {
	RFIDInventoryBackupEntity,
	RFIDInventoryEntity
} from './infrastructure/persistence/mssql/entities/rfid-inventory.entity'
import { RFIDMatchEntity } from './infrastructure/persistence/mssql/entities/rfid-match.entity'
import { FinishedGoodsAuditRepository } from './infrastructure/persistence/mssql/repositories/finished-goods-audit.repository'
import { FinishedGoodsEntitySubscribers } from './infrastructure/persistence/mssql/subscribers'
import {
	BULK_WRITE_INBOUND_EPCS_QUEUE,
	BULK_WRITE_OUTBOUND_EPCS_QUEUE,
	COMMIT_EXCHANGE_MO_QUEUE,
	COMMIT_STOCK_BALANCES_QUEUE,
	COMMIT_STOCK_OUT_QUEUE,
	COMMIT_UPSERT_EPC_MATCH_QUEUE,
	FINISHED_GOODS_JOB_OPTIONS,
	IMPORT_INOUTBOUND_EPCS_QUEUE,
	ROLLBACK_STOCK_TX_QUEUE
} from './infrastructure/queues'
import { FinishedGoodsConsumers } from './infrastructure/queues/consumers'
import { FinsishedGoodsQueueEvents } from './infrastructure/queues/events'
import { MoSyncOutboxWorker } from './infrastructure/queues/mo-sync-outbox.worker'
import { FinishedGoodsControllers } from './presentation/controllers'
import { FinishedGoodsGateway } from './presentation/gateways/finished-goods.gateway'

@Module({
	imports: [
		forwardRef(() => InventoryModule),
		forwardRef(() => OrderModule),
		WarehouseModule,
		DepartmentModule,
		ThirdPartyApiModule,
		RFIDDeviceModule,
		BullModule.registerQueue({ name: BULK_WRITE_INBOUND_EPCS_QUEUE }),
		BullModule.registerQueue({ name: BULK_WRITE_OUTBOUND_EPCS_QUEUE }),
		BullModule.registerQueue({ name: IMPORT_INOUTBOUND_EPCS_QUEUE }),
		BullModule.registerQueue({
			name: COMMIT_STOCK_BALANCES_QUEUE,
			defaultJobOptions: FINISHED_GOODS_JOB_OPTIONS
		}),
		BullModule.registerQueue({
			name: COMMIT_STOCK_OUT_QUEUE,
			defaultJobOptions: FINISHED_GOODS_JOB_OPTIONS
		}),
		BullModule.registerQueue({
			name: COMMIT_EXCHANGE_MO_QUEUE,
			defaultJobOptions: FINISHED_GOODS_JOB_OPTIONS
		}),
		BullModule.registerQueue({
			name: COMMIT_UPSERT_EPC_MATCH_QUEUE,
			defaultJobOptions: FINISHED_GOODS_JOB_OPTIONS
		}),
		BullModule.registerQueue({
			name: ROLLBACK_STOCK_TX_QUEUE,
			defaultJobOptions: FINISHED_GOODS_JOB_OPTIONS
		}),
		TypeOrmModule.forFeature(
			[RFIDInventoryEntity, RFIDInventoryBackupEntity, RFIDMatchEntity],
			DATA_SOURCE_DATA_LAKE
		),
		MongooseModule.forFeature(
			[
				{
					name: FinishedGoodsEpc.name,
					collection: FINISHED_GOODS_EPCS_COLLECTION,
					schema: FinishedGoodsEpcSchema
				},
				{
					name: FinishedGoodsEpcMatch.name,
					collection: FINISHED_GOODS_EPCS_MATCH_COLLECTION,
					schema: FinishedGoodsEpcMatchSchema
				},
				{
					name: DailyMoInventoryLedger.name,
					collection: DAILY_MO_INVENTORY_LEDGER_COLLECTION,
					schema: DailyMoInventoryLedgerSchema
				},

				{
					name: DailyPoShippingProgress.name,
					collection: DAILY_PO_SHIPPING_PROGRESS_COLLECTION,
					schema: DailyPoShippingProgressSchema
				},
				{
					name: StockTransactionSequence.name,
					collection: STOCK_TRANSACTION_SEQUENCE_COLLECTION,
					schema: StockTransactionSequenceSchema
				},
				{
					name: StockHistoryOutbox.name,
					schema: StockHistoryOutboxSchema
				},
				{
					name: MoSyncOutbox.name,
					schema: MoSyncOutboxSchema
				}
			],
			DATA_WAREHOUSE_CONNECTION
		)
	],
	controllers: FinishedGoodsControllers,
	providers: [
		StockHistoryOutboxRepository,
		StockHistoryOutboxWorker,
		MoSyncOutboxRepository,
		MoSyncOutboxWorker,
		MoSyncCdcRecovery,
		...FinishedGoodsConsumers,
		...FinishedGoodsQueryHandlers,
		...FinishedGoodsCommandHandlers,
		...FinishedGoodsEventHandlers,
		...FinishedGoodsSagas,
		...FinishedGoodsEntitySubscribers,
		...FinsishedGoodsQueueEvents,
		...FinishedGoodsCdcHandlers,
		FinishedGoodsGateway,
		ManufacturingOrderExchangeLedgerRepository,
		// ...FinishedGoodsListeners,
		{
			provide: FINISHED_GOODS_EPC_REPOSITORY,
			useClass: FinishedGoodsEpcRepository
		},
		{
			provide: INVENTORY_LEDGER_REPOSITORY,
			useClass: InventoryLedgerRepository
		},
		{
			provide: SHIPPING_PROGRESS_REPOSITORY,
			useClass: ShippingProgressMongoRepository
		},
		{
			provide: STOCK_TX_REPOSITORY,
			useClass: StockTransactionMongoRepository
		},
		{
			provide: STOCK_TRANSACTION_ID_GENERATOR,
			useClass: StockTransactionIdMongoGenerator
		},
		{
			provide: MONGO_EPC_CHANGE_STREAM_FACTORY,
			useClass: MongoEpcChangeStreamFactory
		},
		{
			provide: FINISHED_GOODS_RMDBS_REPOSITORY,
			useClass: FinishedGoodsAuditRepository
		},
		{
			provide: MO_SWAP_UNIT_OF_WORK,
			useClass: MoSwapUnitOfWorkRepository
		},
		{
			provide: MO_SYNC_CDC_RECEIPTS,
			useClass: MoSyncCdcReceiptRepository
		}
	],
	exports: [
		MongooseModule,
		FinishedGoodsGateway,
		FINISHED_GOODS_EPC_REPOSITORY,
		INVENTORY_LEDGER_REPOSITORY,
		SHIPPING_PROGRESS_REPOSITORY,
		STOCK_TX_REPOSITORY,
		FINISHED_GOODS_RMDBS_REPOSITORY
	]
})
export class FinishedGoodsModule implements OnModuleInit {
	constructor(
		private readonly logger: PinoLogger,
		@InjectRedisClient() private readonly redisClient: Redis,
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel,
		@InjectModel(DailyMoInventoryLedger.name, DATA_WAREHOUSE_CONNECTION)
		private readonly dailyMoInventoryLedgerModel: DailyMoInventoryLedgerModel,
		@InjectModel(FinishedGoodsEpcMatch.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcMatchModel: FinishedGoodsEpcMatchModel,
		@InjectModel(PurchaseOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly dailyPoShippingProgressModel: DailyPoShippingProgressModel
	) {}

	async onModuleInit() {
		try {
			await Promise.all([
				this.finishedGoodsEpcModel.syncIndexes(),
				this.finishedGoodsEpcMatchModel.syncIndexes(),
				this.dailyMoInventoryLedgerModel.syncIndexes(),
				this.dailyPoShippingProgressModel.syncIndexes()
			])
			this.redisClient.setnx('cached:rfid:enable_deduplicate_inbound_epc', JSON.stringify({ value: true }))
		} catch (error) {
			this.logger.error(error)
		}
	}
}
