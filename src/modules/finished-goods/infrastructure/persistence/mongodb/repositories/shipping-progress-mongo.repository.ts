import { InjectTransactionHost, TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { format } from 'date-fns'
import { mongo, type AnyBulkWriteOperation, type FilterQuery, type MongooseBulkWriteOptions } from 'mongoose'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { IShippingProgressRepository } from '@modules/finished-goods/application/ports/shipping-progress.repository.port'
import { ExcessOutboundOrderException } from '@modules/finished-goods/domain/exceptions/excess-order.exception'
import { SizeNumber } from '@modules/finished-goods/domain/value-objects/size-number.vo'
import { PurchaseOrder, PurchaseOrderDocument, PurchaseOrderModel } from '@modules/order/schemas/purchase-order.schema'
import {
	DailyPoShippingProgress,
	DailyPoShippingProgressDocument,
	DailyPoShippingProgressModel
} from '../schemas/daily-po-shipping-progress.schema'

type ShippingProgressIncrementKey = `shipping_progress.${string}.shipped_out_qty`

function getLiteralField(input: unknown, field: string) {
	return { $getField: { field: { $literal: field }, input: { $ifNull: [input, {}] } } }
}

function setLiteralField(input: unknown, field: string, value: unknown) {
	return { $setField: { field: { $literal: field }, input: { $ifNull: [input, {}] }, value } }
}

@Injectable()
export class ShippingProgressMongoRepository implements IShippingProgressRepository {
	constructor(
		@InjectModel(PurchaseOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly poShippingProgress: PurchaseOrderModel,
		@InjectModel(DailyPoShippingProgress.name, DATA_WAREHOUSE_CONNECTION)
		private readonly dailyPoShippingProgressModel: DailyPoShippingProgressModel,
		@InjectTransactionHost(DATA_WAREHOUSE_CONNECTION)
		private readonly txHost: TransactionHost<TransactionalAdapterMongoose>
	) {}

	private createShippingProgressIncrementExpression(change: {
		mo_no: string
		po: string | null | undefined
		factory_shoes_style: string
		color_sn: string
		size_ledger: Record<string, { shipped_out_qty: number }>
	}): Record<ShippingProgressIncrementKey, mongo.NumericType> {
		return Object.entries(change.size_ledger).reduce<Record<ShippingProgressIncrementKey, mongo.NumericType>>(
			(acc, [size, fluctuation]) => {
				return {
					...acc,
					[`shipping_progress.${size}.shipped_out_qty`]: fluctuation.shipped_out_qty
				}
			},
			{}
		)
	}

	public async getPoOutboundProgress(
		purchaseOrder: string
	): Promise<Array<{ size_numcode: SizeNumber; order_qty: number; shipped_out_qty: number }>> {
		const poShippingProgress = await this.poShippingProgress.findOne({ po: purchaseOrder }).lean(true)

		if (!poShippingProgress) return []

		return Object.entries(poShippingProgress.shipping_progress).map(([size, balances]) => {
			const { order_qty, shipped_out_qty } = balances
			return {
				size_numcode: new SizeNumber(size),
				order_qty,
				shipped_out_qty
			}
		})
	}

	public async applyShippingProgressForStockOut(
		transactionId: string,
		pendingInventoryFluctuation: Array<{
			mo_no: string
			po: string | null | undefined
			factory_shoes_style: string
			color_sn: string
			size_ledger: Record<string, { shipped_out_qty: number }>
		}>
	): Promise<void> {
		const progressByPo = new Map<
			string,
			{
				source: (typeof pendingInventoryFluctuation)[number]
				size_ledger: Record<string, { shipped_out_qty: number }>
			}
		>()
		for (const change of pendingInventoryFluctuation) {
			if (!change.po) throw new ExcessOutboundOrderException('Stock-out requires a purchase order')

			let progress = progressByPo.get(change.po)
			if (!progress) {
				progress = { source: change, size_ledger: {} }
				progressByPo.set(change.po, progress)
			}

			for (const [size, fluctuation] of Object.entries(change.size_ledger)) {
				progress.size_ledger[size] = {
					shipped_out_qty: (progress.size_ledger[size]?.shipped_out_qty ?? 0) + fluctuation.shipped_out_qty
				}
			}
		}

		for (const [po, progress] of progressByPo) {
			const hasDecimalSize = Object.keys(progress.size_ledger).some((size) => size.includes('.'))
			const conditions = Object.entries(progress.size_ledger).map(([size, fluctuation]) => {
				const sizeProgress = hasDecimalSize
					? getLiteralField('$shipping_progress', size)
					: `$shipping_progress.${size}`
				return {
					$lte: [
						{
							$add: [
								{
									$ifNull: [
										hasDecimalSize
											? getLiteralField(sizeProgress, 'shipped_out_qty')
											: `${sizeProgress}.shipped_out_qty`,
										0
									]
								},
								fluctuation.shipped_out_qty
							]
						},
						hasDecimalSize ? getLiteralField(sizeProgress, 'order_qty') : `${sizeProgress}.order_qty`
					]
				}
			})
			const filter = {
				po,
				$expr: { $and: conditions }
			} as FilterQuery<PurchaseOrderDocument>
			const incrementExpression = this.createShippingProgressIncrementExpression({
				...progress.source,
				size_ledger: progress.size_ledger
			})
			const updatedProgress = hasDecimalSize
				? Object.entries(progress.size_ledger).reduce<unknown>(
						(current, [size, fluctuation]) => ({
							$let: {
								vars: { current },
								in: {
									$let: {
										vars: { sizeProgress: getLiteralField('$$current', size) },
										in: setLiteralField('$$current', size, {
											$mergeObjects: [
												'$$sizeProgress',
												{
													shipped_out_qty: {
														$add: [
															{ $ifNull: [getLiteralField('$$sizeProgress', 'shipped_out_qty'), 0] },
															fluctuation.shipped_out_qty
														]
													}
												}
											]
										})
									}
								}
							}
						}),
						'$shipping_progress'
					)
				: undefined
			const result = await this.poShippingProgress.updateOne(
				filter,
				hasDecimalSize ? [{ $set: { shipping_progress: updatedProgress } }] : { $inc: incrementExpression },
				{ session: this.txHost.tx }
			)

			if (result.matchedCount !== 1)
				throw new ExcessOutboundOrderException('Outbound order exceeded the persisted purchase-order limit')
		}

		const date = format(new Date(), 'yyyy-MM-dd')

		const bulkWriteOptions: mongo.BulkWriteOptions & MongooseBulkWriteOptions = {
			session: this.txHost.tx,
			ordered: false,
			timestamps: true
		}

		const dailyShippingBulkWriteOperator: AnyBulkWriteOperation<DailyPoShippingProgressDocument>[] =
			pendingInventoryFluctuation.map((change) => {
				if (Object.keys(change.size_ledger).some((size) => size.includes('.'))) {
					const shippingPath = `shipping_progress.${change.mo_no}`
					const packingPath = `transaction_history.${transactionId}.packing.${change.mo_no}`
					const shippingProgress = Object.entries(change.size_ledger).reduce<unknown>(
						(current, [size, fluctuation]) => ({
							$let: {
								vars: { current },
								in: setLiteralField('$$current', size, {
									$add: [{ $ifNull: [getLiteralField('$$current', size), 0] }, fluctuation.shipped_out_qty]
								})
							}
						}),
						`$${shippingPath}`
					)
					const packing = Object.entries(change.size_ledger).reduce<unknown>(
						(current, [size, fluctuation]) => setLiteralField(current, size, fluctuation.shipped_out_qty),
						`$${packingPath}`
					)
					return {
						updateOne: {
							filter: { po: change.po, date },
							update: [
								{
									$set: {
										[shippingPath]: shippingProgress,
										[packingPath]: packing,
										[`transaction_history.${transactionId}.time`]: format(new Date(), 'HH:mm'),
										[`transaction_history.${transactionId}.voided`]: false,
										created_at: { $ifNull: ['$created_at', new Date()] }
									}
								}
							],
							upsert: true
						}
					}
				}
				const incrementExpression = Object.entries(change.size_ledger).reduce((acc, [size, fluctuation]) => {
					return {
						...acc,
						[`shipping_progress.${change.mo_no}.${size}`]: fluctuation.shipped_out_qty
					}
				}, {})

				const transactionHistory = Object.entries(change.size_ledger).reduce((acc, [size, fluctuation]) => {
					return {
						...acc,
						[`transaction_history.${transactionId}.packing.${change.mo_no}.${size}`]: fluctuation.shipped_out_qty
					}
				}, {})

				return {
					updateOne: {
						filter: { po: change.po, date },
						update: {
							$setOnInsert: { po: change.po, date },
							$inc: incrementExpression,
							$set: {
								[`transaction_history.${transactionId}.time`]: format(new Date(), 'HH:mm'),
								[`transaction_history.${transactionId}.voided`]: false,
								...transactionHistory
							}
						},
						upsert: true
					}
				}
			})

		await this.dailyPoShippingProgressModel.bulkWrite(dailyShippingBulkWriteOperator, bulkWriteOptions)
	}
}
