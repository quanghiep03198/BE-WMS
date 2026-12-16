import { InjectTransactionHost, Transactional, TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm'
import { Injectable } from '@nestjs/common'
import { format } from 'date-fns'
import { chunk } from 'lodash'
import type { QueryRunner } from 'typeorm'
import { randomUUID } from 'node:crypto'

import { DATA_SOURCE_DATA_LAKE } from '@databases/constants'
import { Bit } from '@databases/transformers/bool.transformer'
import { IFinishedGoodsAuditRepository } from '@modules/finished-goods/application/ports/finished-goods-audit.repository.port'
import type { MoSyncIntent } from '@modules/finished-goods/application/ports/mo-swap-unit-of-work.port'
import type { MoSyncCdcHistoryChange } from '@modules/finished-goods/application/ports/mo-sync-cdc-receipt.port'
import { UpsertEpcsMatchData } from '@modules/finished-goods/domain/types'
import { StationNO } from '@modules/finished-goods/domain/utils'
import { RFIDMatchEntity } from '../entities/rfid-match.entity'
import { MO_SYNC_LOCK_RESOURCE } from '../mo-sync-lock'
import upsertEpcsMatchQuery from '../sql/upsert-epcs-match.sql'
import upsertInboundQuery from '../sql/upsert-inbound.sql'
import upsertOutboundQuery from '../sql/upsert-outbound.sql'

@Injectable()
export class FinishedGoodsAuditRepository implements IFinishedGoodsAuditRepository {
	constructor(
		@InjectTransactionHost(DATA_SOURCE_DATA_LAKE)
		private readonly txHostDL: TransactionHost<TransactionalAdapterTypeOrm>
	) {}

	@Transactional<TransactionalAdapterTypeOrm>(DATA_SOURCE_DATA_LAKE)
	public async commitStockFluctuation(
		data: Array<
			Array<{
				epc: string
				mo_no: string
				size_numcode: string
				factory_code: string
				dept_code: string
				dept_name: string
				storage: string
				station_no: StationNO
			}>
		>
	): Promise<void> {
		await Promise.all(
			data.map(async (payload) => await this.txHostDL.tx.query(upsertInboundQuery, [JSON.stringify(payload)]))
		)
	}

	@Transactional<TransactionalAdapterTypeOrm>(DATA_SOURCE_DATA_LAKE)
	public async commitStockOut(
		data: Array<
			Array<{
				epc: string
				mo_no: string
				size_numcode: string
				factory_code: string
				status: string
				purpose: string
				station_no: StationNO
			}>
		>
	): Promise<void> {
		await Promise.all(
			data.map(async (payload) => await this.txHostDL.tx.query(upsertOutboundQuery, [JSON.stringify(payload)]))
		)
	}

	@Transactional<TransactionalAdapterTypeOrm>(DATA_SOURCE_DATA_LAKE)
	public async exchangeManufacturingOrder(
		exchangeSkus: Array<{ epc: string; sync_id: string }>,
		targetMo: string
	): Promise<void> {
		const currentTimestamp = format(new Date(), 'yyyy-MM-dd HH:mm:ss')

		await Promise.all(
			chunk(exchangeSkus, 2000).map(async (skus) => {
				return await this.txHostDL.tx.getRepository(RFIDMatchEntity).query(
					/* SQL */ `
						WITH RowChanges
						AS   (SELECT *
								FROM   OPENJSON (@0) WITH (epc NVARCHAR (255), sync_id NVARCHAR (255)))
						MERGE INTO dv_rfidmatchmst_cust
						AS target
						USING RowChanges AS source ON target.EPC_Code = source.epc
																AND ISNULL(NULLIF(target.mo_no_actual, ''), target.mo_no) <> @1
						WHEN MATCHED THEN UPDATE
						SET mo_no_actual = @1,
							 sync_id      = source.sync_id,
							 remark       = CONCAT('[${currentTimestamp}] Info: Exchanged from M.O ', '"', target.mo_no, '"');
					`,
					[JSON.stringify(skus), targetMo]
				)
			})
		)
		await this.updateMoHistory(exchangeSkus, (sql, params) => this.txHostDL.tx.query(sql, params))
	}

	@Transactional<TransactionalAdapterTypeOrm>(DATA_SOURCE_DATA_LAKE)
	public async upsertEpcsMatch(payload: UpsertEpcsMatchData, insertOnly: boolean = true): Promise<void> {
		await Promise.all(
			chunk(payload, 100).map(async (data) => {
				const upsertSourceData = data.map((item) => this.toMatchSqlRow(item, insertOnly))

				await this.txHostDL.tx.query(upsertEpcsMatchQuery, [
					JSON.stringify(upsertSourceData),
					(insertOnly ? 1 : 0) satisfies Bit
				])
			})
		)
		if (!insertOnly) await this.updateMoHistory(payload, (sql, params) => this.txHostDL.tx.query(sql, params))
	}

	@Transactional<TransactionalAdapterTypeOrm>(DATA_SOURCE_DATA_LAKE)
	public async isCdcSnapshotCurrent(
		changes: Array<
			Pick<MoSyncCdcHistoryChange, 'epc' | 'source_mo_no' | 'source_mo_no_actual' | 'source_size_numcode'>
		>
	): Promise<boolean> {
		if (!changes.length) return true

		const [result]: Array<{ is_current: number }> = await this.txHostDL.tx.query(
			/* SQL */ `
				WITH Captured AS (
					SELECT * FROM OPENJSON(@0) WITH (
						epc NVARCHAR(255),
						source_mo_no NVARCHAR(20),
						source_mo_no_actual NVARCHAR(20),
						source_size_numcode NVARCHAR(255)
					)
				)
				SELECT CASE WHEN NOT EXISTS (
					SELECT 1
					FROM Captured AS captured
					LEFT JOIN dv_rfidmatchmst_cust AS source ON source.EPC_Code = captured.epc
					WHERE source.EPC_Code IS NULL
						OR ISNULL(source.mo_no, '') <> ISNULL(captured.source_mo_no, '')
						OR ISNULL(source.mo_no_actual, '') <> ISNULL(captured.source_mo_no_actual, '')
						OR ISNULL(source.size_numcode, '') <> ISNULL(captured.source_size_numcode, '')
				) THEN 1 ELSE 0 END AS is_current;
			`,
			[JSON.stringify(changes)]
		)
		return result?.is_current === 1
	}

	@Transactional<TransactionalAdapterTypeOrm>(DATA_SOURCE_DATA_LAKE)
	public async updateCdcMoHistory(
		changes: Array<{
			epc: string
			mo_no: string
			size_numcode: string
			source_mo_no: string
			source_mo_no_actual: string
			source_size_numcode: string
		}>
	): Promise<void> {
		await this.acquireMoSyncLock()
		const latestChanges = [...new Map(changes.map((change) => [change.epc, change])).values()]
		for (const table of ['dv_InvRFIDrecorddet', 'dv_InvRFIDrecorddet_backup_Daily'] as const) {
			await this.txHostDL.tx.query(
				/* SQL */ `
					WITH RowChanges AS (
						SELECT * FROM OPENJSON(@0) WITH (
							epc NVARCHAR(255),
							mo_no NVARCHAR(20),
							size_numcode NVARCHAR(255),
							source_mo_no NVARCHAR(20),
							source_mo_no_actual NVARCHAR(20),
							source_size_numcode NVARCHAR(255)
						)
					)
					UPDATE target
					SET target.mo_no = captured.mo_no, target.size_code = captured.size_numcode
					FROM ${table} AS target
					INNER JOIN dv_rfidmatchmst_cust AS source ON source.EPC_Code = target.EPC_Code
					INNER JOIN RowChanges AS captured ON captured.epc = source.EPC_Code
					WHERE ISNULL(source.mo_no, '') = ISNULL(captured.source_mo_no, '')
						AND ISNULL(source.mo_no_actual, '') = ISNULL(captured.source_mo_no_actual, '')
						AND ISNULL(source.size_numcode, '') = ISNULL(captured.source_size_numcode, '')
						AND ISNULL(NULLIF(source.mo_no_actual, ''), source.mo_no) = captured.mo_no
						AND EXISTS (
							SELECT target.mo_no, target.size_code
							EXCEPT SELECT captured.mo_no, captured.size_numcode
						);
				`,
				[JSON.stringify(latestChanges)]
			)
		}
	}

	private async acquireMoSyncLock(): Promise<void> {
		const result: unknown = await this.txHostDL.tx.query(
			`DECLARE @result INT;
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

	public async applyMoSyncIntent(intent: MoSyncIntent, runner: QueryRunner): Promise<void> {
		const epcs = intent.kind === 'exchange' ? intent.epcs : intent.payload
		const selected = new Set(epcs.map(({ epc }) => epc))
		if (
			selected.size !== epcs.length ||
			intent.history_sizes.length !== selected.size ||
			intent.history_sizes.some(({ epc, size_numcode }) => !size_numcode || !selected.delete(epc))
		)
			throw new Error('MO sync history sizes do not match the intent')
		if (intent.kind === 'exchange') {
			const currentTimestamp = format(new Date(), 'yyyy-MM-dd HH:mm:ss')
			for (const skus of chunk(intent.epcs, 2000)) {
				await runner.query(
					/* SQL */ `
						WITH RowChanges AS (
							SELECT * FROM OPENJSON(@0) WITH (epc NVARCHAR(255), sync_id NVARCHAR(255))
						)
						MERGE INTO dv_rfidmatchmst_cust AS target
						USING RowChanges AS source ON target.EPC_Code = source.epc
						WHEN MATCHED
							AND ISNULL(target.sync_id, '') <> ISNULL(source.sync_id, '')
						THEN UPDATE SET mo_no_actual = @1, sync_id = source.sync_id,
							remark = CONCAT('[${currentTimestamp}] Info: Exchanged from M.O ', '"', target.mo_no, '"');
					`,
					[JSON.stringify(skus), intent.target_mo]
				)
			}
		} else {
			for (const data of chunk(intent.payload, 100))
				await runner.query(upsertEpcsMatchQuery, [
					JSON.stringify(data.map((item) => this.toMatchSqlRow(item, false))),
					0
				])
		}

		await this.updateMoHistory(intent.history_sizes, (sql, params) => runner.query(sql, params), true)
	}

	private async updateMoHistory(
		epcs: Array<{ epc: string; size_numcode?: string }>,
		query: (sql: string, params: unknown[]) => Promise<unknown>,
		useSelectedSize = false
	): Promise<void> {
		const size = useSelectedSize ? 'selected.size_numcode' : 'source.size_numcode'
		for (const batch of chunk(epcs, 2000)) {
			const selected = JSON.stringify(useSelectedSize ? batch : batch.map(({ epc }) => ({ epc })))
			for (const table of ['dv_InvRFIDrecorddet', 'dv_InvRFIDrecorddet_backup_Daily'] as const) {
				await query(
					/* SQL */ `
						UPDATE target
						SET target.mo_no = ISNULL(NULLIF(source.mo_no_actual, ''), source.mo_no),
							target.size_code = ${size}
						FROM ${table} AS target
						INNER JOIN dv_rfidmatchmst_cust AS source ON source.EPC_Code = target.EPC_Code
						INNER JOIN OPENJSON(@0) WITH (epc NVARCHAR(255), size_numcode NVARCHAR(255)) AS selected ON selected.epc = source.EPC_Code
						WHERE ISNULL(target.mo_no, '') <> ISNULL(NULLIF(source.mo_no_actual, ''), ISNULL(source.mo_no, ''))
							OR ISNULL(target.size_code, '') <> ISNULL(${size}, '');
					`,
					[selected]
				)
			}
		}
	}

	private toMatchSqlRow(item: UpsertEpcsMatchData[number], insertOnly: boolean) {
		return {
			...item,
			sync_id: insertOnly ? randomUUID() : item.sync_id,
			cust_shoes_style: item.cust_shoes_style?.replace('/', '\/'),
			factory_code_orders: item.factory_code_produce,
			factory_name_orders: item.factory_code_produce,
			factory_code_produce: item.factory_code_produce,
			factory_name_produce: item.factory_code_produce
		}
	}
}
