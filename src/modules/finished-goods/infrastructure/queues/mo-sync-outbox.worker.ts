import { Inject, Injectable, Logger } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { InjectDataSource } from '@nestjs/typeorm'
import type { DataSource, QueryRunner } from 'typeorm'

import { CdcEchoRegistryService } from '@databases/cdc/services/cdc-echo-registery.service'
import { DATA_SOURCE_DATA_LAKE, DATABASE_SCHEMA } from '@databases/constants'
import { FINISHED_GOODS_AUDIT_REPOSITORY } from '@modules/finished-goods/application/ports/finished-goods-audit.repository.port'
import type { MoSyncIntent } from '@modules/finished-goods/application/ports/mo-swap-unit-of-work.port'
import {
	MoSyncOutboxRepository,
	type MoSyncOutboxEntry
} from '../persistence/mongodb/repositories/mo-sync-outbox.repository'
import { MO_SYNC_LOCK_RESOURCE } from '../persistence/mssql/mo-sync-lock'

type MoSyncWriter = { applyMoSyncIntent(intent: MoSyncIntent, runner: QueryRunner): Promise<void> }

@Injectable()
export class MoSyncOutboxWorker {
	private readonly logger = new Logger(MoSyncOutboxWorker.name)

	constructor(
		@InjectDataSource(DATA_SOURCE_DATA_LAKE) private readonly dataSource: DataSource,
		private readonly outbox: MoSyncOutboxRepository,
		private readonly echo: CdcEchoRegistryService,
		@Inject(FINISHED_GOODS_AUDIT_REPOSITORY) private readonly sql: MoSyncWriter
	) {}

	@Cron(CronExpression.EVERY_SECOND, { waitForCompletion: true })
	async flush(): Promise<void> {
		const runner = this.dataSource.createQueryRunner()
		try {
			await runner.connect()
			while (true) {
				let item: MoSyncOutboxEntry | null = null
				let transactionStarted = false
				let stage = 'begin'
				try {
					await runner.startTransaction()
					transactionStarted = true
					stage = 'lock'
					await this.acquireLock(runner)
					stage = 'read'
					item = await this.outbox.getHead()
					if (!item || (item.next_attempt_at && item.next_attempt_at.getTime() > Date.now())) {
						item = null
						transactionStarted = false
						await runner.rollbackTransaction()
						return
					}
					const markers =
						item.kind === 'exchange'
							? item.epcs.map(({ sync_id }) => sync_id)
							: item.payload.map(({ sync_id }) => sync_id)
					stage = 'register'
					await this.echo.registerOrigins(DATA_SOURCE_DATA_LAKE, DATABASE_SCHEMA, 'dv_rfidmatchmst_cust', markers)
					stage = 'write'
					await this.sql.applyMoSyncIntent(item, runner)
					stage = 'commit'
					await runner.commitTransaction()
					transactionStarted = false
					stage = 'acknowledge'
					await this.outbox.acknowledge(item)
				} catch (error) {
					const code =
						error instanceof Error &&
						'code' in error &&
						typeof error.code === 'string' &&
						/^[A-Z0-9_]{1,32}$/.test(error.code)
							? ` code=${error.code}`
							: ''
					this.logger.error(
						`MO sync outbox processing failed stage=${stage} operation=${item?.operation_id ?? 'unavailable'} (${error instanceof Error ? error.name : 'unknown error'}${code})`
					)
					if (transactionStarted) {
						try {
							await runner.rollbackTransaction()
						} catch (rollbackError) {
							if (!item)
								throw new AggregateError([error, rollbackError], 'MO sync rollback failed', {
									cause: rollbackError
								})
							try {
								await this.outbox.defer(item)
							} catch (deferError) {
								throw new AggregateError([rollbackError, deferError], 'MO sync rollback and defer failed', {
									cause: deferError
								})
							}
							throw rollbackError
						}
					}
					if (!item) throw error
					await this.outbox.defer(item)
					return
				}
			}
		} finally {
			await runner.release()
		}
	}

	private async acquireLock(runner: QueryRunner): Promise<void> {
		const result: unknown = await runner.query(
			/* SQL */ `DECLARE @result INT;
			 EXEC @result = sp_getapplock @Resource = @0, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 0;
			 SELECT @result AS result;`,
			[MO_SYNC_LOCK_RESOURCE]
		)
		const first = Array.isArray(result) ? result[0] : undefined
		if (
			!first ||
			typeof first !== 'object' ||
			!('result' in first) ||
			typeof first.result !== 'number' ||
			first.result < 0
		)
			throw new Error('Unable to acquire MO sync lock')
	}
}
