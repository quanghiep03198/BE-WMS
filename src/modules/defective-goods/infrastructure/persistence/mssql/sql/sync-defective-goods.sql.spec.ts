import syncDefectiveGoodsSql from './sync-defective-goods.sql'

describe('sync defective goods SQL', () => {
	it('updates the CDC origin marker on matched rows', () => {
		expect(syncDefectiveGoodsSql).toMatch(/WHEN MATCHED THEN\s+UPDATE SET\s+target\.sync_id = source\.sync_id,/)
	})

	it.each<[RuntimeEnvironment, string]>([
		['test', 'DV_DATA_LAKE_test'],
		['production', 'DV_DATA_LAKE']
	])('routes the sync write to the %s database', async (environment, database) => {
		const originalEnv = process.env
		try {
			process.env = { ...originalEnv, NODE_ENV: environment, WMS_TEST_DATA_LAKE_DATABASE: 'DV_DATA_LAKE_test' }
			jest.resetModules()
			const { default: query } = await import('./sync-defective-goods.sql')
			expect(query).toContain(`MERGE INTO ${database}.dbo.dv_defective_goods AS target`)
		} finally {
			process.env = originalEnv
			jest.resetModules()
		}
	})
})
