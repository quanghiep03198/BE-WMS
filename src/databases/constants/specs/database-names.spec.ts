describe('MSSQL database names', () => {
	const originalEnv = process.env

	afterEach(() => {
		process.env = originalEnv
		jest.resetModules()
	})

	it('uses the existing database names outside the test environment', async () => {
		process.env = {
			...originalEnv,
			NODE_ENV: 'production',
			WMS_TEST_DATA_LAKE_DATABASE: 'DV_DATA_LAKE_test',
			WMS_TEST_SYSCLOUD_DATABASE: 'syscloud_vn_test',
			WMS_TEST_ERP_DATABASE: 'wuerp_vnrd_test'
		}

		const names = await import('../index')

		expect(names.DATABASE_DATA_LAKE).toBe('DV_DATA_LAKE')
		expect(names.DATABASE_SYSCLOUD).toBe('syscloud_vn')
		expect(names.DATABASE_ERP).toBe('wuerp_vnrd')
	})

	it('uses explicitly configured isolated database names in tests', async () => {
		process.env = {
			...originalEnv,
			NODE_ENV: 'test',
			WMS_TEST_DATA_LAKE_DATABASE: 'DV_DATA_LAKE_test',
			WMS_TEST_SYSCLOUD_DATABASE: 'syscloud_vn_test',
			WMS_TEST_ERP_DATABASE: 'wuerp_vnrd_test'
		}

		const names = await import('../index')

		expect(names.DATABASE_DATA_LAKE).toBe('DV_DATA_LAKE_test')
		expect(names.DATABASE_SYSCLOUD).toBe('syscloud_vn_test')
		expect(names.DATABASE_ERP).toBe('wuerp_vnrd_test')
	})

	it.each(['DV_DATA_LAKE', 'DV_DATA_LAKE_test]; DROP DATABASE x;--'])(
		'rejects an unsafe configured test database name: %s',
		async (database) => {
			process.env = {
				...originalEnv,
				NODE_ENV: 'test',
				WMS_TEST_DATA_LAKE_DATABASE: database
			}

			await expect(import('../index')).rejects.toThrow('WMS_TEST_DATA_LAKE_DATABASE')
		}
	)
})
