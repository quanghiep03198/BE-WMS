import { CdcEchoRegistryService } from '../cdc-echo-registery.service'

describe('CDC echo registry replay', () => {
	it('recognizes the same marker on replay without consuming it', async () => {
		const pipeline = {
			exists: jest.fn().mockReturnThis(),
			exec: jest.fn().mockResolvedValue([[null, 1]])
		}
		const redis = { pipeline: jest.fn().mockReturnValue(pipeline) }
		const registry = new CdcEchoRegistryService(redis as never)

		await expect(registry.findOrigins('source', 'dbo', 'table', ['id'])).resolves.toEqual(new Set(['id']))
		await expect(registry.findOrigins('source', 'dbo', 'table', ['id'])).resolves.toEqual(new Set(['id']))
		expect(pipeline.exists).toHaveBeenCalledTimes(2)
	})

	it('does not classify a failed Redis pipeline as a non-echo', async () => {
		const pipeline = { exists: jest.fn().mockReturnThis(), exec: jest.fn().mockResolvedValue(null) }
		const registry = new CdcEchoRegistryService({ pipeline: () => pipeline } as never)

		await expect(registry.findOrigins('source', 'dbo', 'table', ['id'])).rejects.toThrow('CDC echo pipeline failed')
	})
})
