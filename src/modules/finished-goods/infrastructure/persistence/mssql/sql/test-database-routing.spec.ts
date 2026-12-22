describe('finished-goods MSSQL query routing', () => {
	const originalEnv = process.env

	beforeEach(() => {
		jest.resetModules()
		process.env = {
			...originalEnv,
			NODE_ENV: 'test',
			WMS_TEST_DATA_LAKE_DATABASE: 'DV_DATA_LAKE_test',
			WMS_TEST_ERP_DATABASE: 'wuerp_vnrd_test'
		}
	})

	afterEach(() => {
		process.env = originalEnv
		jest.resetModules()
	})

	it.each([
		['./deprecated/epc-information.sql', 'dv_rfidmatchmst_cust'],
		['./upsert-epcs-match.sql', 'dv_rfidmatchmst_cust'],
		['./upsert-inbound.sql', 'dv_InvRFIDrecorddet'],
		['./upsert-outbound.sql', 'dv_InvRFIDrecorddet']
	])('routes %s to the configured test database', async (modulePath, table) => {
		const { default: query }: { default: string } = await import(modulePath)

		expect(query).toContain(`DV_DATA_LAKE_test.dbo.${table}`)
		expect(query).not.toContain(`DV_DATA_LAKE.dbo.${table}`)
	})

	it.each<[RuntimeEnvironment, string]>([
		['test', 'DV_DATA_LAKE_test'],
		['production', 'DV_DATA_LAKE']
	])('routes both rollback deletes to %s database', async (environment, database) => {
		process.env.NODE_ENV = environment
		const { RollbackStockTxConsumer } = await import('../../../queues/consumers/commit-rollback-stock-tx.consumer')
		const query = jest.fn().mockResolvedValue(undefined)
		const guard = { run: jest.fn((_source, _job, _token, work: () => Promise<void>) => work()) }
		const consumer = new RollbackStockTxConsumer({ tx: { query } } as never, guard as never)
		const job = { data: [{ epc: '303400000000000000000001', status: 'instock' }] }

		await consumer.process(job as never)

		expect(query).toHaveBeenCalledTimes(2)
		expect(query.mock.calls[0][0]).toContain(`FROM ${database}.dbo.dv_InvRFIDrecorddet AS a`)
		expect(query.mock.calls[1][0]).toContain(`FROM ${database}.dbo.dv_InvRFIDrecorddet_backup_Daily AS a`)
		expect(query.mock.calls[0][1]).toEqual([JSON.stringify([{ epc: job.data[0].epc, status: 'A', station: '101' }])])
		expect(query.mock.calls[1][1]).toEqual(query.mock.calls[0][1])
	})
})
