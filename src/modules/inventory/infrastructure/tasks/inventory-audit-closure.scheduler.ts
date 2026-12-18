import { Injectable, OnApplicationBootstrap } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import { InventoryClosureService } from '../../application/services/inventory-closure.service'

@Injectable()
export class InventoryAuditClosureScheduler implements OnApplicationBootstrap {
	constructor(
		private readonly closureService: InventoryClosureService,
		@InjectPinoLogger(InventoryAuditClosureScheduler.name) private readonly logger: PinoLogger
	) {}

	async onApplicationBootstrap(): Promise<void> {
		await this.run()
	}

	@Cron(CronExpression.EVERY_MINUTE, { name: 'AUTO_CHECKOUT_INVENTORY_AUDIT', waitForCompletion: true })
	async run(): Promise<void> {
		try {
			await this.closureService.runScheduledCheckout()
		} catch (error) {
			this.logger.error({ error }, 'Failed to run scheduled inventory checkout')
		}
	}
}
