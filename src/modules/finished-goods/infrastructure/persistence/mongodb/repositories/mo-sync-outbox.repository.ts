import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import type { Model } from 'mongoose'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import type { MoSyncIntent } from '@modules/finished-goods/application/ports/mo-swap-unit-of-work.port'
import { MoSyncOutbox } from '../schemas/mo-sync-outbox.schema'

export type MoSyncOutboxEntry = MoSyncIntent & {
	_id: string
	type: 'intent'
	sequence: unknown
	next_attempt_at?: Date
}

@Injectable()
export class MoSyncOutboxRepository {
	constructor(
		@InjectModel(MoSyncOutbox.name, DATA_WAREHOUSE_CONNECTION) private readonly model: Model<MoSyncOutbox>
	) {}

	async getHead(): Promise<MoSyncOutboxEntry | null> {
		return this.model
			.findOne({ type: 'intent' })
			.sort({ sequence: 1 })
			.read('primary')
			.lean<MoSyncOutboxEntry | null>()
			.exec()
	}

	async hasPendingIntent(): Promise<boolean> {
		return (await this.model.exists({ type: 'intent' }).read('primary').exec()) !== null
	}

	async acknowledge(item: MoSyncOutboxEntry): Promise<void> {
		const result = await this.model.deleteOne({ _id: item._id, type: 'intent' })
		if (result.deletedCount !== 1) throw new Error('MO sync outbox intent was not acknowledged')
	}

	async defer(item: MoSyncOutboxEntry): Promise<void> {
		const result = await this.model.updateOne(
			{ _id: item._id, type: 'intent' },
			{ $inc: { attempts: 1 }, $set: { next_attempt_at: new Date(Date.now() + 5000) } }
		)
		if (result.matchedCount !== 1) throw new Error('MO sync outbox intent was not deferred')
	}
}
