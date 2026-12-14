import { UpsertEpcsMatchData } from '@modules/finished-goods/domain/types'
import { StationNO } from '@modules/finished-goods/domain/utils'
import type { MoSyncCdcHistoryChange } from './mo-sync-cdc-receipt.port'

/**
 * @description This interface defines methods for retrieving raw data from SQL Server for business operations related to inventory management.
 */
export interface IFinishedGoodsAuditRepository {
	commitStockFluctuation(
		data: Array<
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
		>
	): Promise<void>

	commitStockOut(
		epcs: Array<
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
	): Promise<void>

	exchangeManufacturingOrder(
		pendingExchangeEpcs: Array<{ epc: string; sync_id: string }>,
		targetMo: string
	): Promise<void>

	upsertEpcsMatch(payload: UpsertEpcsMatchData, insertOnly?: boolean): Promise<void>

	isCdcSnapshotCurrent(
		changes: Array<
			Pick<MoSyncCdcHistoryChange, 'epc' | 'source_mo_no' | 'source_mo_no_actual' | 'source_size_numcode'>
		>
	): Promise<boolean>

	updateCdcMoHistory(changes: MoSyncCdcHistoryChange[]): Promise<void>
}

export const FINISHED_GOODS_AUDIT_REPOSITORY = Symbol('IFinishedGoodsAuditRepository')
