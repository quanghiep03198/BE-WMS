import { Inject, Injectable } from '@nestjs/common'

import { IMoSyncCdcReceipts, MO_SYNC_CDC_RECEIPTS, type MoSyncCdcResult } from '../ports/mo-sync-cdc-receipt.port'

@Injectable()
export class MoSyncCdcRecovery {
	constructor(@Inject(MO_SYNC_CDC_RECEIPTS) private readonly receipts: IMoSyncCdcReceipts) {}

	async apply(
		eventId: string,
		sourceSequence: string,
		applyMongo: () => Promise<MoSyncCdcResult>,
		writeHistory: (result: MoSyncCdcResult) => Promise<void>
	): Promise<void> {
		const receipt = await this.receipts.applyMongoOnce(eventId, sourceSequence, applyMongo)
		if (receipt.status === 'complete') return
		await writeHistory(receipt.result)
		await this.receipts.markComplete(eventId)
	}
}
