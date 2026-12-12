import { IDepartment } from '@modules/department/department.repository.interface'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { StockFlow } from '@modules/finished-goods/domain/types'
import { ElectronicProductCode } from '@modules/finished-goods/domain/value-objects/epc.vo'
import { SizeNumber } from '@modules/finished-goods/domain/value-objects/size-number.vo'
import { IStorageLocation } from '@modules/warehouse/domain/interfaces/storage-location.interface'
import { GetScanningEpcsBySizeQuery } from '../queries/get-scanning-epcs-by-size/get-scanning-epcs-by-size.query'

export type FinishedGoodsEpcMatchData = {
	epc: string
	mo_no: string
	factory_shoes_style: string
	cust_shoes_style: string
	color_sn: string
	factory_code_produce: string
	size_numcode: string
}

export interface IFinishedGoodsEpcRepository {
	bulkWriteInventoryEpcs({
		action,
		payload
	}: {
		action: StockFlow
		payload: {
			epcs: Array<{
				epc: string
				mo_no: string
				factory_shoes_style: string
				color_sn: string
				size_numcode: string
				factory_code_produce: string
			}>
			deviceSerialNumber: string
		}
	}): Promise<void>

	resolveIneligibleRestockEpcs(deviceSerialNumber: string, manufacturingOrder: string): Promise<void>

	getEligibleStockInEpcs(
		deviceSerialNumber: string,
		manufacturingOrder: string,
		assemblyLine: IDepartment,
		storageLocation: IStorageLocation
	): Promise<Array<ElectronicProductCode>>

	getEligibleRecallEpcs(manufacturingOrder: string, deviceSerialNumber: string): Promise<Array<ElectronicProductCode>>

	getEligibleStockOutEpcs(
		purchaseOrder: string,
		manufacturingOrder: string | Array<string>,
		pendingOutboundSizeQuantities?: Array<{ size_numcode: string; qty: number }>
	): Promise<ElectronicProductCode[]>

	getEpcsInformation(epcs: Array<string>): Promise<
		Array<{
			epc: string
			mo_no: string
			factory_shoes_style: string
			color_sn: string
			size_numcode: string
			factory_code_produce: string
		}>
	>

	getPendingExchangeMos(
		deviceSerialNumber: string,
		sourceMos: string[]
	): Promise<
		Array<{
			epcs: Array<string>
			mo_no: string
			factory_shoes_style: string
			color_sn: string
			sizes: Array<SizeNumber>
			stocked_in_sizes: Array<{ size_numcode: SizeNumber; qty: number }>
			shipped_out_sizes: Array<{ size_numcode: SizeNumber; qty: number }>
		}>
	>

	getPendingExchangeEpcs(query: {
		deviceSerialNumber: string
		manufacturingOrder: string
		previousStatus: Nullish<FinishedGoodsEpcStatus>
		sizeNumber: string
		quantity: number
	}): Promise<
		Array<{ epc: string; mo_no: string; factory_shoes_style: string; color_sn: string; size_numcode: string }>
	>

	getScanningEpcsBySize(query: GetScanningEpcsBySizeQuery): Promise<Array<{ epc: string }>>

	exchangeManufacturingOrder(pendingExchangeEpcs: Array<string>, targetMo: string): Promise<void>

	insertEpcsMatchIfMissing(data: FinishedGoodsEpcMatchData[]): Promise<void>

	upsertEpcsMatch(data: FinishedGoodsEpcMatchData[]): Promise<void>
}

export const FINISHED_GOODS_EPC_REPOSITORY = Symbol('IFinishedGoodsEpcRepository')
