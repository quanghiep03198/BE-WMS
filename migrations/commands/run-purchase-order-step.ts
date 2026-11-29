import { format, isValid, parse } from 'date-fns'
import { vi } from 'date-fns/locale'
import type { mongo } from 'mongoose'
import { orderSearchGrams } from '../../src/modules/order/schemas/order-search-grams.plugin'
import { streamMssqlRows, type MssqlStreamRequest } from '../helpers/mssql-stream.ts'
import { purchaseOrdersSql } from '../sql/purchase-orders.sql'
import { getVietnamCutoffSqlDate } from './cutoff.ts'

const OUTSTANDING_PURCHASE_ORDERS_SQL = /* SQL */ `
	SELECT DISTINCT po, po_qty, outbound_qty, outbound_date, inv_sizes
	FROM DV_DATA_LAKE.dbo.dvview_invoub WITH(NOLOCK)
	WHERE inv_sizes IS NOT NULL AND inv_sizes <> 'NULL' AND brand_name = 'UGG'
	OPTION (RECOMPILE)
`

function text(value: unknown, name: string): string {
	if (typeof value !== 'string' || !value.trim()) throw new Error(`Invalid purchase order ${name}`)
	return value.trim()
}

function date(value: unknown, name: string): string | null {
	if (value === null || value === undefined) return null
	const parsed = parse(String(value), 'yyyy-MM-dd', new Date(), { locale: vi })
	if (!isValid(parsed)) throw new Error(`Invalid purchase order ${name}`)
	return format(parsed, 'yyyy-MM-dd')
}

function parseMap(value: unknown, name: string): Record<string, unknown> {
	if (typeof value !== 'string') throw new Error(`Invalid purchase order ${name}`)
	const parsed: unknown = JSON.parse(value)
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error(`Invalid purchase order ${name}`)
	}
	return Object.fromEntries(Object.entries(parsed))
}

function validatePacking(value: unknown, po: string): Record<string, Record<string, number>> {
	const packing = parseMap(value, `packing for ${po}`)
	const result: Record<string, Record<string, number>> = {}
	for (const [mo, sizes] of Object.entries(packing)) {
		if (!mo || !sizes || typeof sizes !== 'object' || Array.isArray(sizes)) {
			throw new Error(`Invalid packing for ${po}`)
		}
		const entries: Record<string, number> = {}
		for (const [size, quantity] of Object.entries(sizes)) {
			if (!size || typeof quantity !== 'number' || !Number.isFinite(quantity)) {
				throw new Error(`Invalid packing quantity for ${po}`)
			}
			entries[size] = quantity
		}
		result[mo] = entries
	}
	return result
}

function validateProgress(value: unknown, po: string): Record<string, { order_qty: number; shipped_out_qty: number }> {
	const progress = parseMap(value, `shipping progress for ${po}`)
	const result: Record<string, { order_qty: number; shipped_out_qty: number }> = {}
	for (const [size, quantities] of Object.entries(progress)) {
		if (
			!size ||
			!quantities ||
			typeof quantities !== 'object' ||
			!('order_qty' in quantities && 'shipped_out_qty' in quantities) ||
			typeof quantities.order_qty !== 'number' ||
			!Number.isFinite(quantities.order_qty) ||
			typeof quantities.shipped_out_qty !== 'number' ||
			!Number.isFinite(quantities.shipped_out_qty)
		) {
			throw new Error(`Invalid shipping progress for ${po}`)
		}
		result[size] = { order_qty: quantities.order_qty, shipped_out_qty: quantities.shipped_out_qty }
	}
	return result
}

export async function runPurchaseOrderStep(
	pool: { request(): MssqlStreamRequest },
	database: mongo.Db,
	cutoff: Date | undefined
): Promise<{ purchaseOrders: number }> {
	const parameters = cutoff === undefined ? {} : { cutoff: getVietnamCutoffSqlDate(cutoff) }
	const outstandingOrders = new Set<string>()
	for await (const row of streamMssqlRows(pool.request(), OUTSTANDING_PURCHASE_ORDERS_SQL)) {
		if (!row || typeof row !== 'object' || !('po' in row)) throw new Error('Invalid outstanding purchase order row')
		outstandingOrders.add(text(row.po, 'po'))
	}
	const collection = database.collection('purchase_orders')
	await collection.createIndex({ po: 1 }, { name: 'po_idx', unique: true })
	await collection.createIndex({ search_ngrams: 1, po: 1 }, { name: 'po_search_ngrams_idx' })
	const seen = new Set<string>()
	let operations: mongo.AnyBulkWriteOperation[] = []
	for await (const row of streamMssqlRows(pool.request(), purchaseOrdersSql(cutoff !== undefined), parameters)) {
		if (
			!row ||
			typeof row !== 'object' ||
			!(
				'po' in row &&
				'order_qty' in row &&
				'shipping_method' in row &&
				'shipping_destination' in row &&
				'brand_name' in row &&
				'factory_shoes_style' in row &&
				'cust_shoes_style' in row &&
				'color_sn' in row &&
				'packing' in row &&
				'shipping_progress' in row &&
				'xf_date' in row
			)
		) {
			throw new Error('Invalid purchase order row')
		}
		const po = text(row.po, 'po')
		seen.add(po)
		if (typeof row.order_qty !== 'number' || !Number.isFinite(row.order_qty)) {
			throw new Error(`Invalid order quantity for ${po}`)
		}
		if (row.shipping_method !== null && row.shipping_method !== 'AIR' && row.shipping_method !== 'OCEAN') {
			throw new Error(`Invalid shipping method for ${po}`)
		}
		const brandName = text(row.brand_name, 'brand_name')
		const progress = validateProgress(row.shipping_progress, po)
		if (brandName !== 'UGG' || !outstandingOrders.has(po)) {
			for (const quantities of Object.values(progress)) quantities.shipped_out_qty = quantities.order_qty
		}
		const now = new Date()
		operations.push({
			updateOne: {
				filter: { po },
				update: {
					$set: {
						order_qty: row.order_qty,
						...(row.shipping_method === null ? {} : { shipping_method: row.shipping_method }),
						...(row.shipping_destination === null
							? {}
							: { shipping_destination: text(row.shipping_destination, 'shipping_destination') }),
						brand_name: brandName,
						factory_shoes_style: text(row.factory_shoes_style, 'factory_shoes_style'),
						cust_shoes_style: text(row.cust_shoes_style, 'cust_shoes_style'),
						xf_date: date(row.xf_date, 'xf_date'),
						color_sn: text(row.color_sn, 'color_sn'),
						packing: validatePacking(row.packing, po),
						shipping_progress: progress,
						search_ngrams: orderSearchGrams(po),
						updated_at: now
					},
					$setOnInsert: {
						created_at: now,
						...(row.shipping_method === null ? { shipping_method: null } : {}),
						...(row.shipping_destination === null ? { shipping_destination: null } : {})
					}
				},
				upsert: true
			}
		})
		if (operations.length >= 100) {
			const result = await collection.bulkWrite(operations)
			if (!result.isOk()) throw new Error('Failed purchase order batch')
			operations = []
		}
	}
	if (operations.length) {
		const result = await collection.bulkWrite(operations)
		if (!result.isOk()) throw new Error('Failed purchase order batch')
	}
	return { purchaseOrders: seen.size }
}
