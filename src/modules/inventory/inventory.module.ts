import { forwardRef, Module, OnModuleInit } from '@nestjs/common'
import { InjectModel, MongooseModule } from '@nestjs/mongoose'
import { TypeOrmModule } from '@nestjs/typeorm'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import { DATA_SOURCE_DATA_LAKE, DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { FinishedGoodsModule } from '@modules/finished-goods/finished-goods.module'
import { OrderModule } from '../order/order.module'
import { InventoryAuditCommandHandlers } from './application/commands'
import { INVENTORY_AUDIT_REPOSITORY } from './application/ports/inventory-audit.repository.port'
import { INVENTORY_CLOSURE_REPOSITORY } from './application/ports/inventory-closure.repository.port'
import { INVENTORY_RECONCILIATION_AUDIT_REPOSITORY } from './application/ports/inventory-reconciliation-audit.repository.port'
import { PRODUCTION_INVENTORY_REPOSITORY } from './application/ports/production-inventory.repository.port'
import { InventoryAuditQueryHandlers } from './application/queries'
import { InventoryClosureService } from './application/services/inventory-closure.service'
import { InventoryAuditEventHandlers } from './domain/events'
import { InventoryAuditRepository } from './infrastructure/persistence/mongodb/repositories/inventory-audit.repository'
import { ProductInventoryRepository } from './infrastructure/persistence/mongodb/repositories/product-inventory.repository'
import {
	MO_INVENTORY_AUDIT_COLLECTION_NAME,
	MoInventoryAudit,
	MoInventoryAuditModel,
	MoInventoryAuditSchema
} from './infrastructure/persistence/mongodb/schemas/inventory-audit.schema'
import {
	InventoryAuditControl,
	InventoryAuditControlSchema,
	InventoryAuditOperationLock,
	InventoryAuditOperationLockSchema,
	InventoryAuditRollbackSnapshot,
	InventoryAuditRollbackSnapshotSchema,
	InventoryAuditWriteGuard,
	InventoryAuditWriteGuardSchema
} from './infrastructure/persistence/mongodb/schemas/inventory-closure.schema'
import { InboundInventoryEntity } from './infrastructure/persistence/mssql/entities/inbound-inventory.view.entity'
import { InventoryAuditEntity } from './infrastructure/persistence/mssql/entities/inventory-report.entity'
import { OutboundEstimationEntity } from './infrastructure/persistence/mssql/entities/outbound-inventory.view.entity'
import { ProductInventoryReportEntity } from './infrastructure/persistence/mssql/entities/product-inventory.view.entity'
import { SizeInventoryEntity } from './infrastructure/persistence/mssql/entities/size-inventory.view.entity'
import { InventoryReconciliationAuditRepository } from './infrastructure/persistence/mssql/repositories/inventory-reconciliation-audit.repository'
import { InventoryAuditClosureScheduler } from './infrastructure/tasks/inventory-audit-closure.scheduler'
import { InventoryController } from './presentation/controllers/inventory.controller'

@Module({
	imports: [
		OrderModule,
		forwardRef(() => FinishedGoodsModule),
		TypeOrmModule.forFeature(
			[
				InventoryAuditEntity,
				ProductInventoryReportEntity,
				SizeInventoryEntity,
				InboundInventoryEntity,
				OutboundEstimationEntity
			],
			DATA_SOURCE_DATA_LAKE
		),
		MongooseModule.forFeature(
			[
				{
					name: MoInventoryAudit.name,
					collection: MO_INVENTORY_AUDIT_COLLECTION_NAME,
					schema: MoInventoryAuditSchema
				},
				{ name: InventoryAuditControl.name, schema: InventoryAuditControlSchema },
				{ name: InventoryAuditRollbackSnapshot.name, schema: InventoryAuditRollbackSnapshotSchema },
				{ name: InventoryAuditOperationLock.name, schema: InventoryAuditOperationLockSchema },
				{ name: InventoryAuditWriteGuard.name, schema: InventoryAuditWriteGuardSchema }
			],
			DATA_WAREHOUSE_CONNECTION
		)
	],
	controllers: [InventoryController],
	providers: [
		{ provide: INVENTORY_AUDIT_REPOSITORY, useClass: InventoryAuditRepository },
		{ provide: INVENTORY_CLOSURE_REPOSITORY, useExisting: INVENTORY_AUDIT_REPOSITORY },
		InventoryClosureService,
		{ provide: INVENTORY_RECONCILIATION_AUDIT_REPOSITORY, useClass: InventoryReconciliationAuditRepository },
		{ provide: PRODUCTION_INVENTORY_REPOSITORY, useClass: ProductInventoryRepository },
		InventoryAuditClosureScheduler,
		...InventoryAuditQueryHandlers,
		...InventoryAuditCommandHandlers,
		...InventoryAuditEventHandlers
	],
	exports: [MongooseModule, INVENTORY_AUDIT_REPOSITORY]
})
export class InventoryModule implements OnModuleInit {
	constructor(
		@InjectPinoLogger(InventoryModule.name) private readonly logger: PinoLogger,
		@InjectModel(MoInventoryAudit.name, DATA_WAREHOUSE_CONNECTION)
		private readonly moInventoryAuditModel: MoInventoryAuditModel
	) {}

	async onModuleInit() {
		// Không await: createIndexes chờ mọi thành viên replica set, sẽ chặn app start nếu một node đang down/recovering
		await this.moInventoryAuditModel
			.syncIndexes()
			.catch((error) => this.logger.error(`Failed to sync indexes: ${error.message}`))
	}
}
