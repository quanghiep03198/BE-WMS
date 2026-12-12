jest.mock('@configs/index', () => ({
	MSSQL_CONFIG_TOKEN: Symbol('mssql'),
	MONGODB_CONFIG_TOKEN: Symbol('mongodb')
}))

describe('isolated central MSSQL connection', () => {
	const originalEnv = process.env

	afterEach(() => {
		process.env = originalEnv
		jest.restoreAllMocks()
		jest.resetModules()
	})

	it.each([
		['DV_DATA_LAKE_test', 'DV_DATA_LAKE_test'],
		[undefined, 'original_database']
	])('uses the configured central database when the test override is %s', async (override, expected) => {
		process.env = { ...originalEnv, NODE_ENV: 'test' }
		if (override === undefined) delete process.env.WMS_TEST_DATA_LAKE_DATABASE
		else process.env.WMS_TEST_DATA_LAKE_DATABASE = override
		jest.resetModules()
		const { TypeOrmModule } = await import('@nestjs/typeorm')
		const register = jest.spyOn(TypeOrmModule, 'forRootAsync')
		await import('@databases/database.module')
		const central = register.mock.calls
			.map(([options]) => options)
			.find((options) => options.name === 'DATA_SOURCE_DATA_LAKE_CENTRAL')
		if (!central?.useFactory) throw new Error('Central MSSQL connection factory was not registered')
		const config = {
			getOrThrow: (key: string | symbol) =>
				key === 'TENANT_CENTRAL' ? '127.0.0.1' : { type: 'mssql', database: 'original_database' }
		}

		const options = await central.useFactory(config)

		if (options.type !== 'mssql') throw new Error('Expected MSSQL connection options')
		expect(options.database).toBe(expected)
		expect(options.host).toBe('127.0.0.1')
	})
})
