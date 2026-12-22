import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose'
import { Schema as MongooseSchema, type Document, type HydratedDocument, type Model } from 'mongoose'

import { ShippingMethod } from '../types'
import { orderSearchPlugin } from './order-search-grams.plugin'

@Schema()
class PurchaseOrderShippingProgress {
	@Prop({ type: Number, required: true })
	order_qty: number

	@Prop({ type: Number, required: true })
	shipped_out_qty: number
}

const PurchaseOrderShippingProgressSchema = SchemaFactory.createForClass(PurchaseOrderShippingProgress)

const shippingProgressValuePath = new MongooseSchema({ value: PurchaseOrderShippingProgressSchema }).path('value')

function castShippingProgressEntry(entry: unknown, parent?: Document) {
	if (entry == null) return entry
	const document = shippingProgressValuePath.cast(entry) as HydratedDocument<PurchaseOrderShippingProgress>
	if (parent) {
		const markModified = document.markModified.bind(document)
		document.markModified = (path: string) => {
			markModified(path)
			parent.markModified('shipping_progress')
		}
	}
	return document
}

class ShippingProgressMap extends Map<string, unknown> {
	constructor(
		entries: Array<[string, unknown]>,
		private readonly parent?: Document
	) {
		super()
		for (const [size, entry] of entries) super.set(size, castShippingProgressEntry(entry, parent))
	}

	set(size: string, entry: unknown) {
		super.set(size, castShippingProgressEntry(entry, this.parent))
		this.parent?.markModified('shipping_progress')
		return this
	}

	delete(size: string) {
		const deleted = super.delete(size)
		if (deleted) this.parent?.markModified('shipping_progress')
		return deleted
	}

	clear() {
		if (this.size) this.parent?.markModified('shipping_progress')
		super.clear()
	}
}

function castShippingProgress(
	value: Record<string, unknown> | Map<string, unknown> | null | undefined,
	parent?: Document
) {
	if (value == null) return value
	if (!(value instanceof Map) && Object.prototype.toString.call(value) !== '[object Object]')
		throw new TypeError('Expected a shipping progress object')
	const entries = value instanceof Map ? Array.from(value.entries()) : Object.entries(value)
	return new ShippingProgressMap(entries, parent)
}

function validateShippingProgress(value: Map<string, { validateSync(): unknown } | null> | null | undefined) {
	return value == null || Array.from(value.values()).every((entry) => !entry?.validateSync())
}

export const PURCHASE_ORDER_COLLECTION = 'purchase_orders'

@Schema({
	collection: PURCHASE_ORDER_COLLECTION,
	timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
	versionKey: false,
	suppressReservedKeysWarning: false,
	strict: false,
	strictQuery: false,
	readConcern: { level: 'majority' },
	writeConcern: { w: 'majority' }
})
export class PurchaseOrder {
	@Prop({ type: String, required: true })
	po: string

	@Prop({ type: [String], select: false })
	search_ngrams: string[]

	@Prop({ type: Number, required: true })
	order_qty: number

	@Prop({ type: String, required: true })
	brand_name: string

	@Prop({ type: String, required: true })
	cust_shoes_style: string

	@Prop({ type: String, required: true })
	factory_shoes_style: string

	@Prop({ type: String, required: true })
	color_sn: string

	@Prop({ type: Object, required: true })
	packing: Record<string, Record<string, number>>

	@Prop({ type: String, default: null })
	shipping_destination: string | null

	@Prop({ type: String, default: null })
	shipping_method: ShippingMethod | null

	@Prop({
		type: Object,
		default: {},
		validate: validateShippingProgress
	})
	shipping_progress: Map<string, PurchaseOrderShippingProgress>
}

export const PurchaseOrderSchema = SchemaFactory.createForClass(PurchaseOrder)

PurchaseOrderSchema.path('shipping_progress').cast = castShippingProgress

PurchaseOrderSchema.index({ po: 1 }, { unique: true, name: 'po_idx' })
PurchaseOrderSchema.index({ search_ngrams: 1, po: 1 }, { name: 'po_search_ngrams_idx' })
PurchaseOrderSchema.plugin(orderSearchPlugin, { field: 'po' })

PurchaseOrderSchema.virtual('outbound_history', {
	ref: 'DailyPoShippingProgress',
	localField: 'po',
	foreignField: 'po'
})

PurchaseOrderSchema.set('toObject', {
	virtuals: true,
	transform: (_document, result, options) => {
		if (options.flattenMaps && result.shipping_progress instanceof Map)
			return {
				...result,
				shipping_progress: Object.fromEntries(
					Array.from(result.shipping_progress, ([size, value]) => [
						size,
						(value as HydratedDocument<PurchaseOrderShippingProgress> | null)?.toObject({
							virtuals: options.virtuals,
							getters: options.getters
						}) ?? value
					])
				)
			}
		return result
	}
})
PurchaseOrderSchema.set('toJSON', {
	virtuals: true,
	transform: (_document, result, options) => {
		if (options.flattenMaps !== false && result.shipping_progress instanceof Map)
			return {
				...result,
				shipping_progress: Object.fromEntries(
					Array.from(result.shipping_progress, ([size, value]) => [
						size,
						(value as HydratedDocument<PurchaseOrderShippingProgress> | null)?.toJSON({
							virtuals: options.virtuals,
							getters: options.getters
						}) ?? value
					])
				)
			}
		return result
	}
})

export type PurchaseOrderDocument = HydratedDocument<PurchaseOrder> & {
	outbound_history: Array<{
		date: string
		shipping_progress: Record<string, Record<string, number>>
		transaction_history: Map<
			string,
			{
				time: string
				packing: Record<string, Record<string, number>>
				voided: boolean
			}
		>
	}>
}

export type PurchaseOrderModel = Model<PurchaseOrderDocument>
