import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import {
	IInventoryAuditRepository,
	INVENTORY_AUDIT_REPOSITORY
} from '../../application/ports/inventory-audit.repository.port'

@Injectable()
export class InventoryAuditClosureScheduler implements OnApplicationBootstrap {
	constructor(
		@Inject(INVENTORY_AUDIT_REPOSITORY) private readonly repository: IInventoryAuditRepository,
		@InjectPinoLogger(InventoryAuditClosureScheduler.name) private readonly logger: PinoLogger
	) {}

	async onApplicationBootstrap(): Promise<void> {
		await this.run()
	}

	@Cron(CronExpression.EVERY_MINUTE, { name: 'AUTO_CHECKOUT_INVENTORY_AUDIT', waitForCompletion: true })
	async run(): Promise<void> {
		try {
			await this.repository.runScheduledCheckout()
		} catch (error) {
			this.logger.error({ error }, 'Failed to run scheduled inventory checkout')
		}
	}
}
