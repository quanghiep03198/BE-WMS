import { Processor, WorkerHost } from '@nestjs/bullmq'
import { Inject } from '@nestjs/common'
import { Job } from 'bullmq'

import { CdcEchoRegistryService } from '@databases/cdc/services/cdc-echo-registery.service'
import { DATA_SOURCE_DATA_LAKE } from '@databases/constants'
import { MssqlQueueGuard } from '@databases/mssql-availability/mssql-queue-guard.service'
import {
	FINISHED_GOODS_AUDIT_REPOSITORY,
	IFinishedGoodsAuditRepository
} from '@modules/finished-goods/application/ports/finished-goods-audit.repository.port'
import { COMMIT_EXCHANGE_MO_QUEUE } from '..'

@Processor(COMMIT_EXCHANGE_MO_QUEUE)
export class CommitExchangeMoConsumer extends WorkerHost {
	constructor(
		@Inject(FINISHED_GOODS_AUDIT_REPOSITORY)
		private readonly repository: IFinishedGoodsAuditRepository,
		private readonly cdcEchoRegisterService: CdcEchoRegistryService,
		private readonly guard: MssqlQueueGuard
	) {
		super()
	}

	public async process(
		job: Job<{ pendingExchangeEpcs: Array<{ epc: string; sync_id: string }>; targetMo: string }>,
		token?: string
	): Promise<void> {
		return this.guard.run(DATA_SOURCE_DATA_LAKE, job, token, async () => {
			const { pendingExchangeEpcs, targetMo } = job.data
			await this.cdcEchoRegisterService.registerOrigins(
				DATA_SOURCE_DATA_LAKE,
				'dbo',
				'dv_rfidmatchmst_cust',
				job.data.pendingExchangeEpcs.map(({ sync_id }) => sync_id)
			)
			await this.repository.exchangeManufacturingOrder(pendingExchangeEpcs, targetMo)
		})
	}
}
