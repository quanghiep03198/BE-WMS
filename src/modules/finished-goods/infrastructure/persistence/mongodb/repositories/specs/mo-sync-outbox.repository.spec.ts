import { MoSyncOutboxRepository } from '../mo-sync-outbox.repository'

describe('MoSyncOutboxRepository', () => {
	it('reports whether any sync intent is pending', async () => {
		const exec = jest.fn().mockResolvedValue({ _id: 'intent-1' })
		const read = jest.fn().mockReturnValue({ exec })
		const exists = jest.fn().mockReturnValue({ read })
		const repository = new MoSyncOutboxRepository({ exists } as never)

		await expect(repository.hasPendingIntent()).resolves.toBe(true)
		expect(exists).toHaveBeenCalledWith({ type: 'intent' })
		expect(read).toHaveBeenCalledWith('primary')
	})

	it('reports an empty outbox', async () => {
		const exec = jest.fn().mockResolvedValue(null)
		const repository = new MoSyncOutboxRepository({
			exists: jest.fn().mockReturnValue({ read: () => ({ exec }) })
		} as never)

		await expect(repository.hasPendingIntent()).resolves.toBe(false)
	})
})
