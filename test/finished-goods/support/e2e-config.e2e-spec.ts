describe('finished-goods E2E configuration', () => {
	it('resolves application aliases and the Redis client package without opening connections', async () => {
		process.env.NODE_ENV = 'test'
		const configs = await import('@configs/index')

		expect(configs.AppConfig).toBeDefined()
		expect(configs.CACHE_CONFIG_TOKEN).toBeDefined()
	})
})
