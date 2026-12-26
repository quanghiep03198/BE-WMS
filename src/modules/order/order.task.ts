import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { InjectModel } from '@nestjs/mongoose'
import { Cron, CronExpression } from '@nestjs/schedule'
import { InjectDataSource } from '@nestjs/typeorm'
import { flatten } from 'flat'
import omit from 'lodash/omit'
import { AnyBulkWriteOperation } from 'mongoose'
import { InjectPinoLogger } from 'nestjs-pino'
import { DataSource } from 'typeorm'

import { setLiteralField } from '@common/helpers/mongo-literal-field'
import { SuperJson } from '@common/utils'
import { DATA_SOURCE_ERP, DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import {
	ManufacturingOrder,
	ManufacturingOrderDocument,
	ManufacturingOrderModel
} from '@modules/order/schemas/manufacturing-order.schema'
import { PurchaseOrder, PurchaseOrderDocument, PurchaseOrderModel } from '@modules/order/schemas/purchase-order.schema'
import { orderSearchGrams } from './schemas/order-search-grams.plugin'
import recentlyModifiedManufacturingOrderSql from './sql/recently-modified-manufacturing-order.sql'
import recentlyModifiedPurchaseOrdersSql from './sql/recently-modified-purchase-orders.sql'

/**
 * @description - This task is responsible for syncing ERP orders into the system.
 */
@Injectable()
export class OrderTask {
	constructor(
		private readonly configService: ConfigService<ProcessEnv>,
		@InjectDataSource(DATA_SOURCE_ERP)
		private readonly dataSource: DataSource,
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly manufacturingOrderModel: ManufacturingOrderModel,
		@InjectModel(PurchaseOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly purchaseOrderModel: PurchaseOrderModel,
		@InjectPinoLogger(OrderTask.name)
		private readonly logger
	) {}

	@Cron(CronExpression.EVERY_MINUTE, { name: 'SYNC_MANUFACTURING_ORDER_EVERY_MINUTE' })
	public async handleSyncManufacturingOrder() {
		const isProduction = this.configService.get('NODE_ENV') === 'production'
		if (!isProduction) {
			this.logger.warn(`Skipping sync of manufacturing orders in non-production environment.`)
			return
		}

		const modifiedManufacturingOrders = await this.dataSource.query<Array<ManufacturingOrder>>(
			recentlyModifiedManufacturingOrderSql,
			[this.configService.get('APP_TENANCY')]
		)

		if (modifiedManufacturingOrders.length === 0) {
			this.logger.warn(`No recently updated manufacturing orders, skipping upsert.`)
			return
		}

		const bulkWriteOperators: AnyBulkWriteOperation<ManufacturingOrderDocument>[] = modifiedManufacturingOrders.map(
			(item) => {
				const sizeLedger = SuperJson.parse<Record<string, { order_qty: number }>>(item.size_ledger)
				const update = { ...item, size_ledger: sizeLedger }

				let ledger: string | Record<string, unknown> = '$size_ledger'
				for (const [size, quantities] of Object.entries(sizeLedger)) {
					ledger = setLiteralField(ledger, size, (previous) => ({
						$mergeObjects: [
							{ $literal: { stocked_in_qty: 0, total_recall_tx: 0, total_return_tx: 0, shipped_out_qty: 0 } },
							{ $ifNull: [previous, {}] },
							{ $literal: quantities }
						]
					}))
				}
				const fields = omit(update, ['size_ledger', 'mo_no'])
				const set = Object.fromEntries(
					Object.entries(flatten(fields)).map(([key, value]) => [key, { $literal: value }])
				)
				return {
					updateOne: {
						filter: { mo_no: update.mo_no },
						update: [
							{
								$set: {
									...set,
									search_ngrams: { $literal: orderSearchGrams(item.mo_no) },
									size_ledger: ledger,
									revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
								}
							}
						],
						upsert: true
					}
				}
			}
		)

		await this.manufacturingOrderModel.bulkWrite(bulkWriteOperators)
	}

	@Cron(CronExpression.EVERY_MINUTE, { name: 'SYNC_PURCHASE_ORDER_EVERY_MINUTE' })
	public async handleSyncPurchaseOrder() {
		const isProduction = this.configService.get('NODE_ENV') === 'production'

		if (!isProduction) {
			this.logger.warn(`Skipping sync of manufacturing orders in non-production environment.`)
			return
		}

		const modifiedPurchaseOrders = await this.dataSource.query<Array<PurchaseOrder>>(
			recentlyModifiedPurchaseOrdersSql
		)

		if (modifiedPurchaseOrders.length === 0) {
			this.logger.warn(`No recently updated purchase orders, skipping upsert.`)
			return
		}

		const bulkWriteOperators = modifiedPurchaseOrders.map<AnyBulkWriteOperation<PurchaseOrderDocument>>((item) => {
			const shippingProgress = SuperJson.isValid(item.shipping_progress)
				? SuperJson.parse<Record<string, { order_qty: number }>>(item.shipping_progress)
				: {}

			item.packing = SuperJson.isValid(item.packing) ? SuperJson.parse<PurchaseOrder['packing']>(item.packing) : {}

			let progress: string | Record<string, unknown> = '$shipping_progress'
			for (const [size, quantities] of Object.entries(shippingProgress)) {
				progress = setLiteralField(progress, size, (previous) => ({
					$mergeObjects: [
						{ $literal: { shipped_out_qty: 0 } },
						{ $ifNull: [previous, {}] },
						{ $literal: quantities }
					]
				}))
			}
			let packing: string | Record<string, unknown> = '$packing'
			for (const [mo, sizes] of Object.entries(item.packing)) {
				packing = setLiteralField(packing, mo, (previous) => {
					let value: Record<string, unknown> = previous
					for (const [size, quantity] of Object.entries(sizes))
						value = setLiteralField(value, size, () => ({ $literal: quantity }))
					return value
				})
			}
			const insertFields = {
				order_qty: item.order_qty,
				brand_name: item.brand_name,
				factory_shoes_style: item.factory_shoes_style,
				cust_shoes_style: item.cust_shoes_style,
				color_sn: item.color_sn,
				shipping_method: item.shipping_method,
				shipping_destination: item.shipping_destination
			}
			const isInsert = { $eq: [{ $type: '$_id' }, 'missing'] }
			const initialValues = Object.fromEntries(
				Object.entries(insertFields)
					.filter(([, value]) => value !== undefined)
					.map(([field, value]) => [field, { $cond: [isInsert, { $literal: value }, `$${field}`] }])
			)
			return {
				updateOne: {
					filter: { po: item.po },
					update: [
						{
							$set: {
								...initialValues,
								search_ngrams: { $literal: orderSearchGrams(item.po) },
								shipping_progress: progress,
								packing
							}
						}
					],
					upsert: true
				}
			}
		})

		await this.purchaseOrderModel.bulkWrite(bulkWriteOperators, { ordered: false })
	}
}
