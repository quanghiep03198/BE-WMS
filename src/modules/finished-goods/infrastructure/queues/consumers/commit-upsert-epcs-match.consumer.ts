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
import { UpsertEpcsMatchData } from '@modules/finished-goods/domain/types'
import { COMMIT_UPSERT_EPC_MATCH_QUEUE as COMMIT_UPSERT_EPCS_MATCH_QUEUE } from '..'

@Processor(COMMIT_UPSERT_EPCS_MATCH_QUEUE)
export class CommitUpsertEpcsMatchConsumer extends WorkerHost {
	constructor(
		@Inject(FINISHED_GOODS_AUDIT_REPOSITORY)
		private readonly repository: IFinishedGoodsAuditRepository,
		private readonly cdcEchoRegisterService: CdcEchoRegistryService,
		private readonly guard: MssqlQueueGuard
	) {
		super()
	}

	public async process(job: Job<UpsertEpcsMatchData>, token?: string): Promise<void> {
		return this.guard.run(DATA_SOURCE_DATA_LAKE, job, token, async () => {
			await this.cdcEchoRegisterService.registerOrigins(
				DATA_SOURCE_DATA_LAKE,
				'dbo',
				'dv_rfidmatchmst_cust',
				job.data.map(({ sync_id }) => sync_id)
			)
			await this.repository.upsertEpcsMatch(job.data, false)
		})
	}
}
