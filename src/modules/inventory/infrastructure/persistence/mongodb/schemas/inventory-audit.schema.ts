import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose'
import { HydratedDocument, LeanDocument, Model, Schema as MongooseSchema, Types } from 'mongoose'
import MongooseAutoPopulate from 'mongoose-autopopulate'

import type { StorageLocationDocument } from '@modules/warehouse/infrastructure/persistence/mongodb/schemas/storage-location.schema'

export const MO_INVENTORY_AUDIT_COLLECTION_NAME = 'mo_inventory_audit'

@Schema({ _id: false })
class InventoryAuditSizeLedger {
	@Prop({ type: Number, required: true })
	order_qty: number

	@Prop({ type: Number, required: true })
	beginning_inventory_qty: number

	@Prop({ type: Number, required: true })
	stocked_in_qty: number

	@Prop({ type: Number, required: true })
	shipped_out_qty: number

	@Prop({ type: Number, required: true })
	supplemental_stocked_in_qty: number

	@Prop({ type: Number, required: true })
	supplemental_shipped_out_qty: number

	get final_inventory_qty() {
		return (
			this.beginning_inventory_qty +
			this.stocked_in_qty +
			this.supplemental_stocked_in_qty -
			this.shipped_out_qty -
			this.supplemental_shipped_out_qty
		)
	}
}

const InventoryAuditSizeLedgerSchema = SchemaFactory.createForClass(InventoryAuditSizeLedger)

InventoryAuditSizeLedgerSchema.loadClass(InventoryAuditSizeLedger)

const sizeLedgerValuePath = new MongooseSchema({ value: InventoryAuditSizeLedgerSchema }).path('value')

function castSizeLedger(value: Record<string, unknown> | Map<string, unknown> | null | undefined) {
	if (value == null) return value
	if (!(value instanceof Map) && Object.prototype.toString.call(value) !== '[object Object]')
		throw new TypeError('Expected a size ledger object')
	const entries = value instanceof Map ? Array.from(value.entries()) : Object.entries(value)
	return Object.fromEntries(
		entries.map(([size, entry]) => [size, entry == null ? entry : sizeLedgerValuePath.cast(entry)])
	)
}

function validateSizeLedger(value: Record<string, { validateSync(): unknown } | null> | null | undefined) {
	return value == null || Object.values(value).every((entry) => !entry?.validateSync())
}

@Schema({
	collection: MO_INVENTORY_AUDIT_COLLECTION_NAME,
	timestamps: {
		createdAt: 'created_at',
		updatedAt: 'updated_at'
	},
	versionKey: false,
	suppressReservedKeysWarning: false,
	strict: false,
	strictQuery: false,
	readConcern: { level: 'majority' },
	writeConcern: { w: 'majority' }
})
export class MoInventoryAudit {
	@Prop({ type: Number, min: 0, validate: Number.isSafeInteger })
	revision?: number

	@Prop({ type: String, required: true })
	mo_no: string

	@Prop({ type: String, required: true })
	year_month: string

	@Prop({ type: String, required: true })
	inventory_closure_status: 'completed' | 'pending'

	@Prop({ type: Date })
	checked_out_at?: Date

	@Prop({ type: Object })
	supplemental_edit_fields?: Record<
		string,
		Partial<Record<'supplemental_stocked_in_qty' | 'supplemental_shipped_out_qty', boolean>>
	>

	@Prop({
		type: [{ type: Types.ObjectId, ref: 'StorageLocation', autopopulate: true }],
		default: [],
		autopopulate: true
	})
	storage_locations: Array<Types.ObjectId | LeanDocument<StorageLocationDocument>>

	@Prop({ type: Object, validate: validateSizeLedger, required: true })
	size_ledger: Record<string, InventoryAuditSizeLedger>
}

export const MoInventoryAuditSchema = SchemaFactory.createForClass(MoInventoryAudit)

MoInventoryAuditSchema.path('size_ledger').cast = castSizeLedger

MoInventoryAuditSchema.index({ year_month: 1, mo_no: 1 }, { unique: true })

MoInventoryAuditSchema.virtual('mo_specification', {
	ref: 'ManufacturingOrder',
	localField: 'mo_no',
	foreignField: 'mo_no',
	justOne: true
})

MoInventoryAuditSchema.set('toJSON', { virtuals: true })

MoInventoryAuditSchema.set('toObject', { virtuals: true })

MoInventoryAuditSchema.plugin(MongooseAutoPopulate)

export type MoInventoryAuditDocument = HydratedDocument<MoInventoryAudit> & {
	storage_locations: Array<any>
	mo_specification: {
		mo_no: string
		order_qty: number
		brand_name: string
		cust_shoes_style: string
		factory_shoes_style: string
		color_sn: string
		size_ledger: Record<
			string,
			{
				order_qty: number
				stocked_in_qty: number
				total_recall_tx: number
				total_return_tx: number
				shipped_out_qty: number
			}
		>
	}
}

export type MoInventoryAuditModel = Model<MoInventoryAuditDocument>
