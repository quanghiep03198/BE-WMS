import Redis from 'ioredis'
import { Mongoose } from 'mongoose'

import { StockHistoryOutbox, StockHistoryOutboxSchema } from '../../schemas/stock-history-outbox.schema'
import { StockHistoryOutboxWorker } from '../stock-history-outbox.repository'

describe('StockHistoryOutboxWorker with filter sanitization', () => {
	const mongoose = new Mongoose()
	mongoose.set('sanitizeFilter', true)
	const model = mongoose.model(StockHistoryOutbox.name, StockHistoryOutboxSchema.clone())
	const redis = new Redis({ lazyConnect: true })
	const worker = new StockHistoryOutboxWorker(model, redis)
	const now = new Date('2026-11-28T15:37:08.009Z')

	beforeEach(() => {
		jest.useFakeTimers().setSystemTime(now)
	})

	afterEach(() => {
		jest.restoreAllMocks()
		jest.useRealTimers()
	})

	afterAll(() => {
		redis.disconnect()
		mongoose.deleteModel(StockHistoryOutbox.name)
	})

	it('queries only due, unexpired entries without casting operator objects to dates', async () => {
		const find = jest.spyOn(model.collection, 'find').mockReturnValue({
			toArray: async () => []
		})
		const project = jest.spyOn(redis, 'eval')

		await expect(worker.flush()).resolves.toBeUndefined()

		expect(find).toHaveBeenCalledWith(
			{
				nextAttemptAt: expect.objectContaining({ $lte: now }),
				expiresAt: expect.objectContaining({ $gt: now })
			},
			expect.objectContaining({
				readPreference: expect.objectContaining({ mode: 'primary' }),
				sort: { nextAttemptAt: 1, _id: 1 },
				limit: 50
			})
		)
		expect(project).not.toHaveBeenCalled()
	})

	it('projects an eligible entry and acknowledges only its current revision', async () => {
		const entry: StockHistoryOutbox = {
			_id: 'inbound:SI-1',
			direction: 'inbound',
			transactionId: 'SI-1',
			revision: 'revision-1',
			payload: '{"id":"SI-1","voided":false}',
			voided: false,
			nextAttemptAt: now,
			expiresAt: new Date('2026-11-28T16:00:00.000Z')
		}
		jest.spyOn(model.collection, 'find').mockReturnValue({
			toArray: async () => [entry]
		})
		const project = jest.spyOn(redis, 'eval').mockResolvedValue(1)
		const acknowledge = jest
			.spyOn(model.collection, 'deleteOne')
			.mockResolvedValue({ acknowledged: true, deletedCount: 1 })

		await worker.flush()

		expect(project).toHaveBeenCalledWith(
			expect.any(String),
			1,
			'transactions:inbound',
			'SI-1',
			'0',
			'{"id":"SI-1","voided":false}',
			1795881600
		)
		expect(acknowledge).toHaveBeenCalledWith({ _id: 'inbound:SI-1', revision: 'revision-1' }, expect.any(Object))
	})
})
