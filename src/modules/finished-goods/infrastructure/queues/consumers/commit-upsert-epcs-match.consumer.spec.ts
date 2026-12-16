import { TransactionHost } from '@nestjs-cls/transactional'
import { Job } from 'bullmq'

import { DATA_SOURCE_DATA_LAKE } from '@databases/constants'
import { UpsertEpcsMatchData } from '@modules/finished-goods/domain/types'
import { FinishedGoodsAuditRepository } from '@modules/finished-goods/infrastructure/persistence/mssql/repositories/finished-goods-audit.repository'
import { CommitUpsertEpcsMatchConsumer } from './commit-upsert-epcs-match.consumer'

describe('CommitUpsertEpcsMatchConsumer', () => {
	afterEach(() => jest.restoreAllMocks())

	it('registers the markers actually written to SQL before processing the job', async () => {
		const operations: string[] = []
		const registerOrigins = jest.fn(async (_source, _schema, _table, ids: string[]) => {
			operations.push(`register:${ids.join(',')}`)
		})
		const registerOrigin = jest.fn(async () => {
			operations.push('register-wrong-marker')
		})
		const upsertEpcsMatch = jest.fn(async () => {
			operations.push('write')
		})
		const consumer = new CommitUpsertEpcsMatchConsumer(
			{ upsertEpcsMatch } as never,
			{ registerOrigin, registerOrigins } as never,
			{ run: async (_source, _job, _token, callback) => callback() } as never
		)
		const data = [{ sync_id: 'marker-1' }, { sync_id: 'marker-2' }] as UpsertEpcsMatchData
		await consumer.process({ id: '14', data } as Job<UpsertEpcsMatchData>)

		expect(registerOrigins).toHaveBeenCalledWith(DATA_SOURCE_DATA_LAKE, 'dbo', 'dv_rfidmatchmst_cust', [
			'marker-1',
			'marker-2'
		])
		expect(operations).toEqual(['register:marker-1,marker-2', 'write'])
	})

	it('registers the same per-EPC markers that the SQL repository writes', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
		} as never)
		const query = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({ tx: { query } } as never)
		const registerOrigins = jest.fn().mockResolvedValue(undefined)
		const consumer = new CommitUpsertEpcsMatchConsumer(
			repository,
			{ registerOrigins } as never,
			{ run: async (_source, _job, _token, callback) => callback() } as never
		)
		const data = [
			{ epc: 'E1', sync_id: 'marker-1' },
			{ epc: 'E2', sync_id: 'marker-2' }
		] as UpsertEpcsMatchData

		await consumer.process({ id: '14', data } as Job<UpsertEpcsMatchData>)

		const sqlRows = JSON.parse(query.mock.calls[0][1][0]) as Array<{ epc: string; sync_id: string }>
		expect(registerOrigins.mock.calls[0][3]).toEqual(['marker-1', 'marker-2'])
		expect(sqlRows.map(({ epc, sync_id }) => ({ epc, sync_id }))).toEqual([
			{ epc: 'E1', sync_id: 'marker-1' },
			{ epc: 'E2', sync_id: 'marker-2' }
		])
	})
})
