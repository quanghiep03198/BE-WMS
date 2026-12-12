export const MO_SYNC_CDC_RECEIPTS = Symbol('MO_SYNC_CDC_RECEIPTS')

export type MoSyncCdcHistoryChange = {
	epc: string
	mo_no: string
	size_numcode: string
	source_mo_no: string
	source_mo_no_actual: string
	source_size_numcode: string
}

export type MoSyncCdcResult = {
	operation: 'insert' | 'update'
	history_changes: MoSyncCdcHistoryChange[]
}

export type MoSyncCdcReceiptResult = {
	status: 'mongo_applied' | 'complete'
	result: MoSyncCdcResult
}

export interface IMoSyncCdcReceipts {
	applyMongoOnce(
		eventId: string,
		sourceSequence: string,
		apply: () => Promise<MoSyncCdcResult>
	): Promise<MoSyncCdcReceiptResult>
	markComplete(eventId: string): Promise<void>
}
