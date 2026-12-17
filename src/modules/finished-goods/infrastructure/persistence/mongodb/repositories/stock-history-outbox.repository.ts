import { Injectable, Logger } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { Cron, CronExpression } from '@nestjs/schedule'
import Redis from 'ioredis'
import { ClientSession, Model, trusted } from 'mongoose'
import { randomUUID } from 'node:crypto'

import { SuperJson } from '@common/utils'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { IInoutboundTransaction } from '@modules/finished-goods/application/types'
import { InjectRedisClient } from '@redis/decorators'
import { StockHistoryDirection, StockHistoryOutbox } from '../schemas/stock-history-outbox.schema'

/**
 * @description
 * Chạy các thao tác trên danh sách hiện tại theo transaction ID, không dựa trên chỉ số từ lần đọc trước.
 * Sử dụng Redis để quản lý danh sách các thao tác cần thực hiện theo transaction ID.
 *
 * **Vì sao cần đoạn Lua script này:**
 * - Đảm bảo rằng các thao tác trên danh sách Redis được thực hiện theo transaction ID.
 * - Tránh việc bỏ sót hoặc thực hiện trùng lặp các thao tác khi có nhiều worker cùng xử lý.
 * - Quản lý thời hạn sống của các mục trong danh sách Redis để tránh lưu trữ lâu dài không cần thiết.
 */
const PROJECT_HISTORY = /* lua */ `
local deadline = tonumber(ARGV[4])
if tonumber(redis.call('TIME')[1]) >= deadline then return 0 end
for index, value in ipairs(redis.call('LRANGE', KEYS[1], 0, -1)) do
	local ok, item = pcall(cjson.decode, value)
	if ok and type(item) == 'table' and item.id == ARGV[1] then
		if ARGV[2] == '1' and item.voided ~= true then
			item.voided = true
			redis.call('LSET', KEYS[1], index - 1, cjson.encode(item))
		end
		if redis.call('TTL', KEYS[1]) == -1 then redis.call('EXPIREAT', KEYS[1], deadline) end
		return 1
	end
end
if ARGV[3] ~= '' then
	redis.call('LPUSH', KEYS[1], ARGV[3])
	if redis.call('TTL', KEYS[1]) == -1 then redis.call('EXPIREAT', KEYS[1], deadline) end
end
return 1
`

/**
 * @author [quanghiep03198](https://github.com/quanghiep03198)
 * @description
 * Repository để quản lý các thao tác lưu trữ lịch sử tồn kho theo transaction ID.
 * Cung cấp các phương thức để thêm mới và đánh dấu void các bản ghi lịch sử tồn kho.
 * Sử dụng Redis để đảm bảo các thao tác trên danh sách lịch sử tồn kho được thực hiện theo transaction ID.
 *
 * **Vì sao cần repository này:**
 * - Đảm bảo các thao tác trên lịch sử tồn kho được thực hiện theo transaction ID.
 * - Tránh việc bỏ sót hoặc thực hiện trùng lặp các thao tác khi có nhiều worker cùng xử lý.
 * - Quản lý thời hạn sống của các bản ghi lịch sử tồn kho để tránh lưu trữ lâu dài không cần thiết.
 */
@Injectable()
export class StockHistoryOutboxRepository {
	constructor(
		@InjectModel(StockHistoryOutbox.name, DATA_WAREHOUSE_CONNECTION)
		private readonly model: Model<StockHistoryOutbox>
	) {}

	/**
	 * @description Thêm một giao dịch vào hàng đợi lịch sử tồn kho.
	 * @param direction
	 * @param transaction
	 * @param session
	 */
	async enqueue<T extends StockHistoryDirection>(
		direction: T,
		transaction: IInoutboundTransaction<T>,
		session: ClientSession
	): Promise<void> {
		const now = new Date()
		await this.model.create(
			[
				{
					_id: `${direction}:${transaction.id}`,
					direction,
					transactionId: transaction.id,
					revision: randomUUID(),
					payload: SuperJson.stringify(transaction),
					voided: false,
					nextAttemptAt: now,
					expiresAt: this.historyDeadline(now)
				}
			],
			{ session }
		)
	}

	/**
	 * @description Đánh dấu một giao dịch trong hàng đợi lịch sử tồn kho là hủy (voided).
	 * @param direction
	 * @param transactionId
	 * @param session
	 */
	async enqueueVoid(direction: StockHistoryDirection, transactionId: string, session: ClientSession): Promise<void> {
		const now = new Date()
		await this.model.updateOne(
			{ _id: `${direction}:${transactionId}` },
			{
				$set: { revision: randomUUID(), voided: true, nextAttemptAt: now },
				$setOnInsert: { direction, transactionId, expiresAt: this.historyDeadline(now) }
			},
			{ upsert: true, session }
		)
	}

	private historyDeadline(now: Date): Date {
		const deadline = new Date(now)
		deadline.setHours(23, 59, 59, 999)
		if (deadline <= now) deadline.setDate(deadline.getDate() + 1)
		return deadline
	}
}

@Injectable()
export class StockHistoryOutboxWorker {
	private readonly logger = new Logger(StockHistoryOutboxWorker.name)

	constructor(
		@InjectModel(StockHistoryOutbox.name, DATA_WAREHOUSE_CONNECTION)
		private readonly model: Model<StockHistoryOutbox>,
		@InjectRedisClient() private readonly redis: Redis
	) {}

	@Cron(CronExpression.EVERY_SECOND, { waitForCompletion: true })
	async flush(): Promise<void> {
		const now = new Date()
		const batch = await this.model
			// Keep server-owned date operators intact under the global sanitizeFilter setting.
			.find({ nextAttemptAt: trusted({ $lte: now }), expiresAt: trusted({ $gt: now }) })
			.read('primary')
			.sort({ nextAttemptAt: 1, _id: 1 })
			.limit(50)
			.lean()
			.exec()

		for (const item of batch) {
			const revision = { _id: item._id, revision: item.revision }
			const payload =
				item.voided && item.payload
					? SuperJson.stringify({
							...SuperJson.parse<IInoutboundTransaction<StockHistoryDirection>>(item.payload),
							voided: true
						})
					: (item.payload ?? '')
			try {
				await this.redis.eval(
					PROJECT_HISTORY,
					1,
					`transactions:${item.direction}`,
					item.transactionId,
					item.voided ? '1' : '0',
					payload,
					Math.floor(item.expiresAt.getTime() / 1000)
				)
			} catch (error) {
				this.logger.warn(`Could not project ${item._id} to Redis: ${String(error)}`)
				await this.model.updateOne(revision, { $set: { nextAttemptAt: new Date(Date.now() + 5000) } })
				return
			}
			await this.model.deleteOne(revision)
		}
	}
}
