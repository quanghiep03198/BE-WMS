import { Processor, WorkerHost } from '@nestjs/bullmq'
import { Inject } from '@nestjs/common'
import { Job } from 'bullmq'

import { DATA_SOURCE_DATA_LAKE } from '@databases/constants'
import { MssqlQueueGuard } from '@databases/mssql-availability/mssql-queue-guard.service'
import {
	FINISHED_GOODS_AUDIT_REPOSITORY,
	IFinishedGoodsAuditRepository
} from '@modules/finished-goods/application/ports/finished-goods-audit.repository.port'
import { COMMIT_STOCK_BALANCES_QUEUE } from '..'
import { StationNO } from '../../../domain/utils'

@Processor(COMMIT_STOCK_BALANCES_QUEUE)
export class CommitStockBalancesConsumer extends WorkerHost {
	constructor(
		@Inject(FINISHED_GOODS_AUDIT_REPOSITORY) private readonly repository: IFinishedGoodsAuditRepository,
		private readonly guard: MssqlQueueGuard
	) {
		super()
	}

	public async process(
		job: Job<
			Array<
				Array<{
					epc: string
					mo_no: string
					size_numcode: string
					factory_code: string
					status: string
					purpose: string
					dept_code: string
					dept_name: string
					storage: string
					station_no: StationNO
				}>
			>,
			void
		>,
		token?: string
	) {
		return this.guard.run(DATA_SOURCE_DATA_LAKE, job, token, () => this.repository.commitStockFluctuation(job.data))
	}
}
