import { IQueryHandler, QueryHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'
import { format } from 'date-fns'
import { isEqual } from 'lodash'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import {
	DailyPoShippingProgress,
	DailyPoShippingProgressModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/daily-po-shipping-progress.schema'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { ISizeLedgerFluctuation } from '../../../ports/inventory-ledger.repository.port'
import { IInoutboundTransaction } from '../../../types'
import { GetCurrentShippingTxQuery } from '../impl/get-current-shipping-tx.query'

@QueryHandler(GetCurrentShippingTxQuery)
export class GetCurrentShippingTxHandler implements IQueryHandler<GetCurrentShippingTxQuery> {
	constructor(
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel,
		@InjectModel(DailyPoShippingProgress.name, DATA_WAREHOUSE_CONNECTION)
		private readonly dailyPoShippingProgressModel: DailyPoShippingProgressModel
	) {}

	public async execute(): Promise<IInoutboundTransaction<'outbound'>[]> {
		const now = new Date()
		const currentShippingProgress = await this.dailyPoShippingProgressModel
			.find({ date: format(now, 'yyyy-MM-dd') })
			.lean()

		if (!currentShippingProgress.length) return []

		const from = new Date(now)
		const to = new Date(now)
		from.setHours(0, 0, 0, 0)
		to.setHours(23, 59, 59, 999)

		const persistedCurrentTx = await this.finishedGoodsEpcModel.aggregate<{
			last_tx: string
			po: string
			mo_no: string
			size_ledger: Record<string, Pick<ISizeLedgerFluctuation, 'shipped_out_qty'>>
		}>([
			{
				$match: {
					scannable: false,
					deleted: false,
					status: FinishedGoodsEpcStatus.SHIPPED,
					outbound_at: {
						$gte: from,
						$lte: to
					}
				}
			},
			{
				$group: {
					_id: {
						last_tx: '$last_tx',
						mo_no: '$mo_no',
						po: '$po',
						size_numcode: '$size_numcode'
					},
					shipped_out_qty: {
						$sum: {
							$cond: [{ $eq: ['$status', 'shipped'] }, 1, 0]
						}
					}
				}
			},
			{
				$group: {
					_id: {
						last_tx: '$_id.last_tx',
						po: '$_id.po',
						mo_no: '$_id.mo_no'
					},
					size_ledger: {
						$push: {
							k: '$_id.size_numcode',
							v: {
								shipped_out_qty: '$shipped_out_qty'
							}
						}
					}
				}
			},
			{
				$project: {
					_id: 0,
					last_tx: '$_id.last_tx',
					po: '$_id.po',
					mo_no: '$_id.mo_no',
					size_ledger: {
						$arrayToObject: '$size_ledger'
					}
				}
			}
		])

		return currentShippingProgress.flatMap((progress) =>
			Object.entries(progress.transaction_history).map(([id, tx]) => {
				const changes = Object.entries(tx.packing).map(([mo_no, ledger]) => ({
					mo_no,
					size_ledger: Object.fromEntries(
						Object.entries(ledger).map(([size, shipped_out_qty]) => [size, { shipped_out_qty }])
					)
				}))
				const qty = changes.reduce(
					(total, change) =>
						total + Object.values(change.size_ledger).reduce((sum, size) => sum + size.shipped_out_qty, 0),
					0
				)
				const matchedEpcs = persistedCurrentTx.filter(
					(persisted) => persisted.last_tx === id && persisted.po === progress.po
				)
				const reversible =
					!tx.voided &&
					changes.length > 0 &&
					matchedEpcs.length === changes.length &&
					changes.every((change) =>
						matchedEpcs.some(
							(persisted) =>
								persisted.mo_no === change.mo_no && isEqual(persisted.size_ledger, change.size_ledger)
						)
					)
				return {
					id,
					qty,
					changes,
					reversible,
					voided: tx.voided,
					tx_at: tx.time,
					po: progress.po,
					tx_type: 'stock_out'
				} satisfies IInoutboundTransaction<'outbound'>
			})
		)
	}
}
