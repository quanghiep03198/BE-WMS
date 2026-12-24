import { Inject, Logger } from '@nestjs/common'
import { createHash } from 'node:crypto'

import { CdcHandler } from '@databases/cdc/decorators'
import { CdcChangeContext, ICdcHandler } from '@databases/cdc/types'
import { DATA_SOURCE_DATA_LAKE, DATABASE_SCHEMA } from '@databases/constants'
import {
	FINISHED_GOODS_AUDIT_REPOSITORY,
	IFinishedGoodsAuditRepository
} from '@modules/finished-goods/application/ports/finished-goods-audit.repository.port'
import {
	FINISHED_GOODS_EPC_REPOSITORY,
	IFinishedGoodsEpcRepository
} from '@modules/finished-goods/application/ports/finished-goods-epc.repository.port'
import type { MoSyncCdcResult } from '@modules/finished-goods/application/ports/mo-sync-cdc-receipt.port'
import { MoSyncCdcRecovery } from '@modules/finished-goods/application/services/mo-sync-cdc-recovery'
import { SizeNumber } from '@modules/finished-goods/domain/value-objects/size-number.vo'
import { MoSyncOutboxRepository } from '@modules/finished-goods/infrastructure/persistence/mongodb/repositories/mo-sync-outbox.repository'
import { ORDER_REPOSITORY } from '@modules/order/order.constant'
import { IOrderRepository } from '@modules/order/order.repository.interface'

@CdcHandler({
	schema: DATABASE_SCHEMA,
	sourceName: 'dv_rfidmatchmst_cust',
	dataSourceToken: DATA_SOURCE_DATA_LAKE,
	pollIntervalMs: 1000,
	originMarkerColumn: 'sync_id',
	replayableEchoMarkers: true
})
export class FinishedGoodsEpcMatchCdcHandler implements ICdcHandler {
	private readonly logger = new Logger(FinishedGoodsEpcMatchCdcHandler.name)

	constructor(
		@Inject(ORDER_REPOSITORY) private readonly orderRepository: IOrderRepository,
		@Inject(FINISHED_GOODS_EPC_REPOSITORY) private readonly finishedGoodsEpcRepository: IFinishedGoodsEpcRepository,
		@Inject(FINISHED_GOODS_AUDIT_REPOSITORY) private readonly auditRepository: IFinishedGoodsAuditRepository,
		private readonly recovery: MoSyncCdcRecovery,
		private readonly outbox: MoSyncOutboxRepository
	) {}

	async handle({
		table,
		changes
	}: CdcChangeContext<{
		EPC_Code: string
		mo_no: string
		mo_no_actual: string | null
		mo_noseq: string
		shoestyle_codefactory: string
		cust_shoestyle: string
		color_sn: string
		factory_code_produce: string
		size_qty: number
		size_numcode: string
	}>): Promise<void> {
		for (const change of changes) {
			this.logger.debug(change)

			const operation = change.operation
			if (operation === 'delete') continue
			const sequence = change.sequence
			if (!change.lsn || !sequence) throw new Error('CDC event identity is missing')
			const eventId = createHash('sha256')
				.update(
					JSON.stringify([
						table,
						operation,
						change.lsn.toLowerCase(),
						sequence.toLowerCase(),
						change.data.map(({ EPC_Code }) => EPC_Code).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
					])
				)
				.digest('hex')

			if (await this.outbox.hasPendingIntent()) throw new Error('MO sync outbox has pending intents')

			await this.recovery.apply(
				eventId,
				sequence,
				async (): Promise<MoSyncCdcResult> => {
					const sourceSnapshot = change.data.map((row) => ({
						epc: row.EPC_Code,
						source_mo_no: row.mo_no,
						source_mo_no_actual: row.mo_no_actual ?? '',
						source_size_numcode: row.size_numcode
					}))
					if (!(await this.auditRepository.isCdcSnapshotCurrent(sourceSnapshot)))
						return { operation, history_changes: [] }

					const manufacturingOrders = await this.orderRepository.getManyManufacturingOrders([
						...new Set(change.data.map((row) => row.mo_no_actual || row.mo_no))
					])
					const manufacturingOrderSizeRun = new Map<string, string[]>(
						manufacturingOrders.map((mo) => {
							if (!mo.size_ledger) throw new Error('CDC manufacturing order or size ledger not found')
							return [
								mo.mo_no,
								mo.size_ledger instanceof Map ? Array.from(mo.size_ledger.keys()) : Object.keys(mo.size_ledger)
							]
						})
					)

					const matchData = change.data.map((row) => {
						const mo_no = row.mo_no_actual || row.mo_no
						const sizes = manufacturingOrderSizeRun.get(mo_no)
						if (!sizes) throw new Error('CDC manufacturing order or size ledger not found')
						const size_numcode =
							typeof row.size_numcode === 'string'
								? row.size_numcode
										.split('/')
										.find(
											(size) =>
												size.trim() &&
												Number.isFinite(Number(new SizeNumber(size).normalize())) &&
												sizes.some((s) => new SizeNumber(s).isEqual(new SizeNumber(size)))
										)
								: undefined
						if (!size_numcode) throw new Error('CDC size does not match the manufacturing order ledger')

						return {
							epc: row.EPC_Code,
							mo_no,
							mo_noseq: row.mo_noseq,
							old_mo_no: row.mo_no,
							factory_shoes_style: row.shoestyle_codefactory,
							cust_shoes_style: row.cust_shoestyle,
							color_sn: row.color_sn,
							factory_code_produce: row.factory_code_produce,
							size_numcode,
							source_mo_no: row.mo_no,
							source_mo_no_actual: row.mo_no_actual ?? '',
							source_size_numcode: row.size_numcode
						}
					})

					if (operation === 'insert') await this.finishedGoodsEpcRepository.insertEpcsMatchIfMissing(matchData)
					else await this.finishedGoodsEpcRepository.upsertEpcsMatch(matchData)

					return {
						operation,
						history_changes: matchData.map(
							({ epc, mo_no, size_numcode, source_mo_no, source_mo_no_actual, source_size_numcode }) => ({
								epc,
								mo_no,
								size_numcode,
								source_mo_no,
								source_mo_no_actual,
								source_size_numcode
							})
						)
					}
				},
				async ({ operation, history_changes }) => {
					if (operation === 'update' && history_changes.length)
						await this.auditRepository.updateCdcMoHistory(history_changes)
				}
			)
		}
	}
}
