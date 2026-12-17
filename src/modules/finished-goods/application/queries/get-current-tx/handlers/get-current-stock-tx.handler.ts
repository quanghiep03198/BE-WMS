import { Logger } from '@nestjs/common'
import { IQueryHandler, QueryHandler } from '@nestjs/cqrs'
import { InjectModel } from '@nestjs/mongoose'
import { format } from 'date-fns'
import Redis from 'ioredis'
import isEqual from 'lodash/isEqual'
import orderBy from 'lodash/orderBy'
import pick from 'lodash/pick'
import sortBy from 'lodash/sortBy'

import { SuperJson } from '@common/utils'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { IDepartment } from '@modules/department/department.repository.interface'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import {
	DailyMoInventoryLedger,
	DailyMoInventoryLedgerModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/daily-mo-inventory-ledger.schema'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { IStorageLocation } from '@modules/warehouse/domain/interfaces/storage-location.interface'
import { InjectRedisClient } from '@redis/decorators'
import { ISizeLedgerFluctuation } from '../../../ports/inventory-ledger.repository.port'
import { IInoutboundTransaction, StockTxType } from '../../../types'
import { GetCurrentStockTxQuery } from '../impl/get-current-stock-tx.query'

@QueryHandler(GetCurrentStockTxQuery)
export class GetCurrentStockTxHandler implements IQueryHandler<GetCurrentStockTxQuery> {
	private readonly logger = new Logger(GetCurrentStockTxHandler.name)

	constructor(
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel,
		@InjectModel(DailyMoInventoryLedger.name, DATA_WAREHOUSE_CONNECTION)
		private readonly dailyMoInventoryLedgerModel: DailyMoInventoryLedgerModel
	) {}

	public async execute(): Promise<IInoutboundTransaction<'inbound'>[]> {
		const from = new Date()
		from.setHours(0, 0, 0, 0)
		const to = new Date()
		to.setHours(23, 59, 59, 999)

		const persistedCurrentTx = await this.finishedGoodsEpcModel.aggregate<{
			id: string
			tx_type: StockTxType
			mo_no: string
			changes: Record<string, Omit<ISizeLedgerFluctuation, 'shipped_out_qty'>>
		}>([
			{
				$match: {
					scannable: true,
					deleted: false,
					status: { $in: [FinishedGoodsEpcStatus.IN_STOCK, FinishedGoodsEpcStatus.RECALLED] },
					inbound_times: { $gte: 1 },
					$or: [
						{
							status: FinishedGoodsEpcStatus.IN_STOCK,
							inbound_at: {
								$gte: from,
								$lt: to
							}
						},
						{
							status: FinishedGoodsEpcStatus.RECALLED,
							recalled_at: {
								$gte: from,
								$lt: to
							}
						}
					]
				}
			},
			{
				$addFields: {
					tx_type: {
						$cond: [{ $eq: ['$status', 'instock'] }, 'stock_in', 'recall']
					}
				}
			},
			{
				$group: {
					_id: {
						last_tx: '$last_tx',
						mo_no: '$mo_no',
						size_numcode: '$size_numcode',
						tx_type: '$tx_type'
					},
					stocked_in_qty: {
						$sum: {
							$cond: [
								{
									$and: [{ $eq: ['$status', FinishedGoodsEpcStatus.IN_STOCK] }, { $eq: ['$inbound_times', 1] }]
								},
								1,
								0
							]
						}
					},
					total_recall_tx: {
						$sum: {
							$cond: [{ $eq: ['$status', 'recalled'] }, 1, 0]
						}
					},
					total_return_tx: {
						$sum: {
							$cond: [
								{
									$and: [{ $eq: ['$status', 'instock'] }, { $gt: ['$inbound_times', 1] }]
								},
								1,
								0
							]
						}
					}
				}
			},
			{
				$group: {
					_id: {
						last_tx: '$_id.last_tx',
						tx_type: '$_id.tx_type',
						mo_no: '$_id.mo_no'
					},
					size_ledger: {
						$push: {
							k: '$_id.size_numcode',
							v: {
								stocked_in_qty: '$stocked_in_qty',
								total_recall_tx: '$total_recall_tx',
								total_return_tx: '$total_return_tx'
							}
						}
					}
				}
			},
			{
				$project: {
					_id: 0,
					id: '$_id.last_tx',
					tx_type: '$_id.tx_type',
					mo_no: '$_id.mo_no',
					changes: { $arrayToObject: '$size_ledger' }
				}
			}
		])

		const dailyLedger = await this.dailyMoInventoryLedgerModel
			.find({ date: format(new Date(), 'yyyy-MM-dd') })
			.populate([
				{
					path: 'transaction_history.$*.assembly_line',
					select: 'name'
				},
				{
					path: 'transaction_history.$*.storage_location',
					select: 'name'
				}
			])

		const transactions = dailyLedger.flatMap((item) => {
			const tx = item.transaction_history.entries().map(([id, tx]) => {
				const persistedChanges = persistedCurrentTx.find((item) => item.id === id)?.changes

				return {
					id,
					mo_no: item.mo_no,
					tx_at: tx.time,
					assembly_line: tx.assembly_line as IDepartment,
					storage_location: tx.storage_location as IStorageLocation,
					qty: tx.size_ledger
						.values()
						.reduce(
							(sum, changes) =>
								sum +
								(tx.tx_type === 'stock_in'
									? changes.stocked_in_qty + changes.total_return_tx
									: tx.tx_type === 'recall'
										? changes.total_recall_tx
										: 0),
							0
						),
					tx_type: tx.tx_type,
					changes: Object.fromEntries(tx.size_ledger) as Record<string, ISizeLedgerFluctuation>,
					voided: tx.voided,
					reversible: !persistedChanges
						? false
						: !tx.voided &&
							tx.size_ledger.entries().every(([size, changes]) => {
								return (
									changes.stocked_in_qty === persistedChanges[size].stocked_in_qty &&
									changes.total_recall_tx === persistedChanges[size].total_recall_tx &&
									changes.total_return_tx === persistedChanges[size].total_return_tx
								)
							})
				} satisfies IInoutboundTransaction<'inbound'>
			})
			return tx.toArray()
		})

		return orderBy(transactions, (item) => item.tx_at, 'desc')
	}
}
