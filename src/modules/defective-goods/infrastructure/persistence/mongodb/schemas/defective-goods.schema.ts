import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose'
import { Types, type HydratedDocument, type PaginateModel } from 'mongoose'
import MongooseAutoPopulate from 'mongoose-autopopulate'
import MongooseDelete, { SoftDeleteDocument, SoftDeleteModel } from 'mongoose-delete'
import MongooseLeanVirtuals from 'mongoose-lean-virtuals'
import MongoosePaginate from 'mongoose-paginate-v2'

import {
	CombinationStrategy,
	DefectiveCategory,
	DefectiveGoodsOutboundPurpose,
	DefectiveGoodsSource,
	DefectiveGoodsUnit,
	DefectiveLocation
} from '@modules/defective-goods/domain/constants'
import { DepartmentDocument } from '@modules/department/schemas/department.schema'
import { UserDocument } from '@modules/user/infrastructure/persistence/mongodb/schemas/user.schema'

const DEFECTIVE_GOODS_COLLECTION: Readonly<string> = 'defective_goods'

@Schema({
	collection: DEFECTIVE_GOODS_COLLECTION,
	timestamps: {
		createdAt: 'created_at',
		updatedAt: 'updated_at'
	},
	versionKey: false,
	suppressReservedKeysWarning: false,
	// strict: true,
	strictQuery: false,
	readConcern: { level: 'majority' },
	writeConcern: { w: 'majority' },
	read: 'primary'
})
export class DefectiveGoods {
	@Prop({ type: String, required: true, length: 24, immutable: true })
	epc: string

	@Prop({ type: String, trim: true, uppercase: true, default: null })
	brand_name: Nullish<string>

	@Prop({ type: String, trim: true, uppercase: true, default: null })
	mo_no: Nullish<string>

	@Prop({ type: String, trim: true, uppercase: true, default: null })
	po: Nullish<string>

	@Prop({ type: String, trim: true, uppercase: true, required: true })
	factory_shoes_style: string

	@Prop({ type: String, trim: true, required: true })
	cust_shoes_style: string

	@Prop({ type: String, required: true })
	color_sn: string

	@Prop({ type: String, required: true, trim: true })
	size_numcode: string

	@Prop({ type: String, enum: DefectiveCategory, required: true })
	defective_category: DefectiveCategory

	@Prop({ type: String, required: true, transform: (v: string) => (typeof v === 'string' ? v.normalize('NFC') : v) })
	defective_description: string

	@Prop({ type: [String], default: undefined })
	description_image_ids?: string[]

	@Prop({ type: String, select: false })
	description_legacy_hash?: string

	/**
	 * Tương ứng với cột shoe_source trong mssql
	 */
	@Prop({ type: String, default: DefectiveGoodsSource.FINAL_INSPECTION })
	shoe_source: DefectiveGoodsSource

	@Prop({ type: Types.ObjectId, ref: 'Department', autopopulate: true })
	assembly_line: Types.ObjectId

	@Prop({ type: Types.ObjectId, ref: 'Department', autopopulate: true })
	sewing_line: Types.ObjectId

	/**
	 * Tương đương với ri_type trong MSSQL
	 */
	@Prop({ type: String, enum: CombinationStrategy, required: true })
	combination_strategy: CombinationStrategy

	@Prop({ type: String, enum: DefectiveLocation, required: true })
	defective_location: DefectiveLocation

	@Prop({ type: String, enum: DefectiveGoodsUnit, required: true })
	unit: DefectiveGoodsUnit

	@Prop({ type: String, trim: true, uppercase: true })
	storage_location: string

	@Prop({ type: Date, default: null })
	inbound_at: Nullish<Date>

	@Prop({ type: String, enum: DefectiveGoodsOutboundPurpose })
	outbound_purpose?: DefectiveGoodsOutboundPurpose

	@Prop({ type: Date, default: null })
	outbound_at: Nullish<Date>

	@Prop({ type: Date, default: null })
	deleted_at?: Date | null

	@Prop({ type: Types.ObjectId, ref: 'User', autopopulate: true })
	created_by: Types.ObjectId

	@Prop({ type: Types.ObjectId, ref: 'User', autopopulate: true })
	updated_by?: Types.ObjectId

	@Prop({ type: Types.ObjectId, ref: 'User', autopopulate: true })
	deleted_by?: Types.ObjectId
}

export const DefectiveGoodsSchema = SchemaFactory.createForClass(DefectiveGoods)

DefectiveGoodsSchema.index({ outbound_at: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 })
DefectiveGoodsSchema.index({ epc: 1 }, { unique: true, partialFilterExpression: { deleted: false } })
DefectiveGoodsSchema.index(
	{ combination_strategy: 1, inbound_at: 1, storage_location: 1, _id: -1 },
	{
		name: 'idx_inbound_keyset',
		partialFilterExpression: {
			deleted: false,
			inbound_at: null,
			storage_location: null
		}
	}
)
DefectiveGoodsSchema.index(
	{ combination_strategy: 1, outbound_at: 1, _id: -1 },
	{
		name: 'idx_outbound_keyset',
		partialFilterExpression: {
			deleted: false,
			outbound_at: null
		}
	}
)
DefectiveGoodsSchema.index(
	{
		deleted: 1,
		defective_category: 1,
		brand_name: 1,
		mo_no: 1,
		po: 1,
		factory_shoes_style: 1,
		cust_shoes_style: 1,
		color_sn: 1,
		size_numcode: 1,
		sewing_line: 1,
		assembly_line: 1,
		created_at: -1,
		_id: -1
	},
	{ name: 'idx_defective_goods_filters' }
)

DefectiveGoodsSchema.plugin(MongoosePaginate)
DefectiveGoodsSchema.plugin(MongooseDelete, { overrideMethods: true })
DefectiveGoodsSchema.plugin(MongooseAutoPopulate)
DefectiveGoodsSchema.plugin(MongooseLeanVirtuals)

DefectiveGoodsSchema.loadClass(DefectiveGoods)

for (const op of ['deleteOne', 'deleteMany', 'findOneAndDelete'] as const) {
	DefectiveGoodsSchema.pre(op, function () {
		throw new Error(`Hard delete via ${op} is not allowed, use delete()/deleteById()`)
	})
}

export type DefectiveGoodsDocument = HydratedDocument<
	DefectiveGoods,
	{
		created_at: Date
		updated_at?: Nullish<Date>
		assembly_line: DepartmentDocument
		sewing_line: DepartmentDocument
		created_by: UserDocument
		updated_by: UserDocument
	}
> &
	SoftDeleteDocument

export type DefectiveGoodsModel = SoftDeleteModel<DefectiveGoodsDocument> & PaginateModel<DefectiveGoodsDocument>
