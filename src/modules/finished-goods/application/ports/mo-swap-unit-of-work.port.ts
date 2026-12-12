import type { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import type { MoSwapCandidate, MoSwapPlan, MoSwapSnapshot } from '@modules/finished-goods/domain/models/mo-swap-plan'
import type { UpsertEpcsMatchData } from '@modules/finished-goods/domain/types'

export const MO_SWAP_UNIT_OF_WORK = Symbol('MO_SWAP_UNIT_OF_WORK')

export class MoSwapConcurrencyException extends Error {}

export type MoSwapRead = { candidates: MoSwapCandidate[]; snapshot: MoSwapSnapshot }

export type ExchangeInput = { deviceSerialNumber: string; sourceMos: string[]; targetMo: string }

export type UpsertInput = {
	deviceSerialNumber: string
	sourceMo: string
	targetMo: string
	previousStatus: Nullish<FinishedGoodsEpcStatus>
	sizeNumber: string
	quantity: number
}

export type MoSyncIntent = { history_sizes: MoSwapPlan['history_sizes'] } & (
	| {
			operation_id: string
			kind: 'exchange'
			target_mo: string
			epcs: Array<{ epc: string; sync_id: string }>
	  }
	| { operation_id: string; kind: 'upsert'; payload: UpsertEpcsMatchData }
)

export interface IMoSwapUnitOfWork {
	loadExchange(input: ExchangeInput): Promise<MoSwapRead>
	loadUpsert(input: UpsertInput): Promise<MoSwapRead>
	commit(plan: MoSwapPlan, intent: MoSyncIntent): Promise<void>
}
