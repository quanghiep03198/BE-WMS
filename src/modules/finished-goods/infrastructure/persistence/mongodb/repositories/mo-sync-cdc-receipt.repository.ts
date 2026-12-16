import { InjectTransactionHost, Transactional, TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { mongo, type Model } from 'mongoose'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import {
	IMoSyncCdcReceipts,
	type MoSyncCdcReceiptResult,
	type MoSyncCdcResult
} from '@modules/finished-goods/application/ports/mo-sync-cdc-receipt.port'
import { MoSyncOutbox } from '../schemas/mo-sync-outbox.schema'

type CdcReceipt = {
	_id: string
	type: 'cdc_receipt'
	sequence: unknown
	status: 'mongo_applied' | 'complete'
	source_sequence: string
	resolved?: MoSyncCdcResult
}

@Injectable()
export class MoSyncCdcReceiptRepository implements IMoSyncCdcReceipts {
	constructor(
		@InjectTransactionHost(DATA_WAREHOUSE_CONNECTION)
		private readonly txHost: TransactionHost<TransactionalAdapterMongoose>,
		@InjectModel(MoSyncOutbox.name, DATA_WAREHOUSE_CONNECTION)
		private readonly model: Model<CdcReceipt>
	) {}

	async applyMongoOnce(
		eventId: string,
		sourceSequence: string,
		apply: () => Promise<MoSyncCdcResult>
	): Promise<MoSyncCdcReceiptResult> {
		if (this.txHost.isTransactionActive()) throw new Error('CDC recovery requires no active Mongo transaction')
		return this.applyMongoInTransaction(eventId, sourceSequence, apply)
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION)
	private async applyMongoInTransaction(
		eventId: string,
		sourceSequence: string,
		apply: () => Promise<MoSyncCdcResult>
	): Promise<MoSyncCdcReceiptResult> {
		const _id = `cdc:${eventId}`
		const result = await this.model.updateOne(
			{ _id, type: 'cdc_receipt' },
			{
				$setOnInsert: {
					_id,
					type: 'cdc_receipt',
					sequence: mongo.Long.ZERO,
					source_sequence: sourceSequence,
					status: 'mongo_applied'
				}
			},
			{ upsert: true, session: this.txHost.tx }
		)
		if (result.upsertedCount === 1) {
			const resolved = await apply()
			const updated = await this.model.updateOne(
				{ _id, type: 'cdc_receipt' },
				{ $set: { resolved } },
				{ session: this.txHost.tx }
			)
			if (updated.matchedCount !== 1) throw new Error('CDC receipt was not updated with its resolved payload')
			return { status: 'mongo_applied', result: resolved }
		}
		if (result.matchedCount !== 1) throw new Error('CDC receipt was not created or found')
		const receipt = await this.model.findOne({ _id, type: 'cdc_receipt' }).session(this.txHost.tx).lean().exec()
		if (receipt?.status !== 'mongo_applied' && receipt?.status !== 'complete')
			throw new Error('CDC receipt has an invalid status')
		if (receipt.source_sequence !== sourceSequence) throw new Error('CDC receipt sequence does not match the event')
		if (!receipt.resolved) throw new Error('CDC receipt is missing its resolved payload')
		return { status: receipt.status, result: receipt.resolved }
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION)
	async markComplete(eventId: string): Promise<void> {
		const result = await this.model.updateOne(
			{ _id: `cdc:${eventId}`, type: 'cdc_receipt' },
			{ $set: { status: 'complete' } },
			{ session: this.txHost.tx }
		)
		if (result.matchedCount !== 1) throw new Error('CDC receipt not found')
	}
}
