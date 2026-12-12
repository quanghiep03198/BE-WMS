import { MoSyncCdcRecovery } from '../mo-sync-cdc-recovery'

describe('MO sync CDC recovery', () => {
	const resolved = {
		operation: 'update',
		history_changes: [{ epc: 'EPC-1', mo_no: 'MO-1', size_numcode: '09' }]
	}

	it('completes the receipt only after writing its persisted resolution', async () => {
		const actions: string[] = []
		const receipts = {
			applyMongoOnce: jest.fn(async () => {
				actions.push('receipt')
				return { status: 'mongo_applied' as const, result: resolved }
			}),
			markComplete: jest.fn(async () => void actions.push('complete'))
		}
		const recovery = new MoSyncCdcRecovery(receipts)

		await recovery.apply(
			'event-1',
			'sequence-1',
			async () => void actions.push('mongo'),
			async (result) => {
				expect(result).toBe(resolved)
				actions.push('sql')
			}
		)

		expect(actions).toEqual(['receipt', 'sql', 'complete'])
		expect(receipts.applyMongoOnce).toHaveBeenCalledWith('event-1', 'sequence-1', expect.any(Function))
		expect(receipts.markComplete).toHaveBeenCalledWith('event-1')
	})

	it('retries SQL from the persisted resolution without reapplying Mongo', async () => {
		const receipts = {
			applyMongoOnce: jest.fn().mockResolvedValue({ status: 'mongo_applied', result: resolved }),
			markComplete: jest.fn().mockResolvedValue(undefined)
		}
		const applyMongo = jest.fn()
		const writeHistory = jest.fn().mockResolvedValue(undefined)

		await new MoSyncCdcRecovery(receipts).apply('event-1', 'sequence-1', applyMongo, writeHistory)

		expect(applyMongo).not.toHaveBeenCalled()
		expect(writeHistory).toHaveBeenCalledWith(resolved)
		expect(receipts.markComplete).toHaveBeenCalledWith('event-1')
	})

	it('does not repeat either database write for a completed event', async () => {
		const receipts = {
			applyMongoOnce: jest.fn().mockResolvedValue({ status: 'complete', result: resolved }),
			markComplete: jest.fn()
		}
		const applyMongo = jest.fn()
		const writeHistory = jest.fn()

		await new MoSyncCdcRecovery(receipts).apply('event-1', 'sequence-1', applyMongo, writeHistory)

		expect(applyMongo).not.toHaveBeenCalled()
		expect(writeHistory).not.toHaveBeenCalled()
		expect(receipts.markComplete).not.toHaveBeenCalled()
	})

	it('leaves the receipt incomplete when the SQL history write fails', async () => {
		const receipts = {
			applyMongoOnce: jest.fn().mockResolvedValue({ status: 'mongo_applied', result: resolved }),
			markComplete: jest.fn()
		}
		const error = new Error('test history failure')

		await expect(
			new MoSyncCdcRecovery(receipts).apply('event-1', 'sequence-1', jest.fn(), jest.fn().mockRejectedValue(error))
		).rejects.toBe(error)

		expect(receipts.markComplete).not.toHaveBeenCalled()
	})

	it('retries SQL after receipt completion fails without reapplying Mongo', async () => {
		const receipts = {
			applyMongoOnce: jest.fn().mockResolvedValue({ status: 'mongo_applied', result: resolved }),
			markComplete: jest
				.fn()
				.mockRejectedValueOnce(new Error('test completion failure'))
				.mockResolvedValueOnce(undefined)
		}
		const applyMongo = jest.fn()
		const writeHistory = jest.fn().mockResolvedValue(undefined)
		const recovery = new MoSyncCdcRecovery(receipts)

		await expect(recovery.apply('event-1', 'sequence-1', applyMongo, writeHistory)).rejects.toThrow(
			'test completion failure'
		)
		await recovery.apply('event-1', 'sequence-1', applyMongo, writeHistory)

		expect(applyMongo).not.toHaveBeenCalled()
		expect(writeHistory).toHaveBeenCalledTimes(2)
		expect(writeHistory).toHaveBeenNthCalledWith(1, resolved)
		expect(writeHistory).toHaveBeenNthCalledWith(2, resolved)
	})
})
