import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose'
import { Schema as MongooseSchema } from 'mongoose'

@Schema({ collection: 'mo_sync_outbox', versionKey: false, strict: false })
export class MoSyncOutbox {
	@Prop({ type: String, required: true })
	_id: string

	@Prop({ type: String, required: true })
	type: 'counter' | 'intent' | 'cdc_receipt'

	@Prop({ type: MongooseSchema.Types.Mixed, required: true })
	sequence: unknown

	@Prop({ type: String })
	source_sequence?: string

	@Prop({ type: String })
	status?: 'mongo_applied' | 'complete'

	@Prop({ type: MongooseSchema.Types.Mixed })
	resolved?: unknown
}

export const MoSyncOutboxSchema = SchemaFactory.createForClass(MoSyncOutbox)
