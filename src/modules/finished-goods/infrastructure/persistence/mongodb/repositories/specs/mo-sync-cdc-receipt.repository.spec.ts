import { TransactionHost } from '@nestjs-cls/transactional'

import { MoSyncCdcReceiptRepository } from '../mo-sync-cdc-receipt.repository'

describe('MO sync CDC receipts', () => {
	afterEach(() => jest.restoreAllMocks())

	const resolved = {
		operation: 'update',
		history_changes: [{ epc: 'EPC-1', mo_no: 'MO-1', size_numcode: '09' }]
	}

	function setup() {
		const session = {}
		const withTransaction = jest.fn((_propagation: unknown, _options: unknown, fn: () => unknown) => fn())
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({ withTransaction } as never)
		const model = { updateOne: jest.fn(), findOne: jest.fn() }
		const txHost = { tx: session, isTransactionActive: jest.fn().mockReturnValue(false) }
		const repository = new MoSyncCdcReceiptRepository(txHost as never, model as never)
		return { repository, model, session, withTransaction, txHost }
	}

	it('stores the resolved SQL history payload atomically with the Mongo change', async () => {
		const { repository, model, session, withTransaction } = setup()
		model.updateOne
			.mockResolvedValueOnce({ upsertedCount: 1, matchedCount: 0 })
			.mockResolvedValueOnce({ matchedCount: 1 })
		const apply = jest.fn().mockResolvedValue(resolved)

		await expect(repository.applyMongoOnce('event-1', 'sequence-1', apply)).resolves.toEqual({
			status: 'mongo_applied',
			result: resolved
		})
		expect(withTransaction).toHaveBeenCalledTimes(1)
		expect(model.updateOne.mock.calls[0][2]).toMatchObject({ session, upsert: true })
		expect(model.updateOne.mock.calls[0][1].$setOnInsert).toMatchObject({ source_sequence: 'sequence-1' })
		expect(model.updateOne.mock.calls[1]).toEqual([
			{ _id: 'cdc:event-1', type: 'cdc_receipt' },
			{ $set: { resolved } },
			{ session }
		])
		expect(apply).toHaveBeenCalledTimes(1)
	})

	it.each(['mongo_applied', 'complete'] as const)(
		'returns the persisted resolution and does not repeat Mongo work for an existing %s receipt',
		async (status) => {
			const { repository, model } = setup()
			model.updateOne.mockResolvedValue({ upsertedCount: 0, matchedCount: 1 })
			model.findOne.mockReturnValue({
				session: () => ({
					lean: () => ({ exec: jest.fn().mockResolvedValue({ status, resolved, source_sequence: 'sequence-1' }) })
				})
			})
			const apply = jest.fn()

			await expect(repository.applyMongoOnce('event-1', 'sequence-1', apply)).resolves.toEqual({
				status,
				result: resolved
			})
			expect(apply).not.toHaveBeenCalled()
		}
	)

	it('propagates a failed Mongo update so the transaction can roll back', async () => {
		const { repository, model } = setup()
		model.updateOne.mockResolvedValue({ upsertedCount: 1, matchedCount: 0 })
		const error = new Error('test Mongo failure')
		await expect(repository.applyMongoOnce('event-1', 'sequence-1', jest.fn().mockRejectedValue(error))).rejects.toBe(
			error
		)
	})

	it('rejects a receipt whose sequence differs from the event being replayed', async () => {
		const { repository, model } = setup()
		model.updateOne.mockResolvedValue({ upsertedCount: 0, matchedCount: 1 })
		model.findOne.mockReturnValue({
			session: () => ({
				lean: () => ({
					exec: jest.fn().mockResolvedValue({
						status: 'mongo_applied',
						resolved,
						source_sequence: 'different-sequence'
					})
				})
			})
		})

		await expect(repository.applyMongoOnce('event-1', 'sequence-1', jest.fn())).rejects.toThrow(
			'CDC receipt sequence does not match the event'
		)
	})

	it('fails explicitly when completing a missing receipt', async () => {
		const { repository, model } = setup()
		model.updateOne.mockResolvedValue({ matchedCount: 0 })
		await expect(repository.markComplete('event-1')).rejects.toThrow('CDC receipt not found')
	})

	it('rejects an outer Mongo transaction before applying a CDC event', async () => {
		const { repository, model, txHost } = setup()
		txHost.isTransactionActive.mockReturnValue(true)
		const apply = jest.fn()

		await expect(repository.applyMongoOnce('event-1', 'sequence-1', apply)).rejects.toThrow(
			'CDC recovery requires no active Mongo transaction'
		)
		expect(model.updateOne).not.toHaveBeenCalled()
		expect(apply).not.toHaveBeenCalled()
	})
})
