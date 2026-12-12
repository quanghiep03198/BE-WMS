jest.mock('@common/utils', () => {
	const values: Record<string, string> = { DB_HOST: 'test-host', TENANT_DEV: 'test-host' }
	return { env: (key: string) => values[key] }
})

describe('manufacturing order SQL routing', () => {
	const originalEnv = process.env

	afterEach(() => {
		process.env = originalEnv
		jest.resetModules()
	})

	it('uses the isolated ERP database without a linked server in tests', async () => {
		process.env = { ...originalEnv, NODE_ENV: 'test', WMS_TEST_ERP_DATABASE: 'wuerp_vnrd_test' }
		const { default: sql } = await import('./manufacturing-order.sql')

		expect(sql).toContain('wuerp_vnrd_test.dbo.NORMALIZE_SIZE_NUMBER')
		expect(sql).toContain('wuerp_vnrd_test.dbo.ta_manufacturmst')
		expect(sql).not.toContain('wuerp_vnrd.dbo.')
		expect(sql).not.toContain('ERP100.')
	})

	it('preserves the development linked-server query outside tests', async () => {
		process.env = { ...originalEnv, NODE_ENV: 'production', WMS_TEST_ERP_DATABASE: 'wuerp_vnrd_test' }
		const { default: sql } = await import('./manufacturing-order.sql')

		expect(sql).toContain('wuerp_vnrd.dbo.NORMALIZE_SIZE_NUMBER')
		expect(sql).toContain('ERP100.wuerp_vnrd.dbo.ta_manufacturmst')
		expect(sql).not.toContain('wuerp_vnrd_test')
	})
})
