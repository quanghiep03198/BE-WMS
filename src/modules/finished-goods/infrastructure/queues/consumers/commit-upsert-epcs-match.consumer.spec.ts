import { DATA_SOURCE_DATA_LAKE } from '@databases/constants'
import { UpsertEpcsMatchData } from '@modules/finished-goods/domain/types'
import { Job } from 'bullmq'
import { CommitUpsertEpcsMatchConsumer } from './commit-upsert-epcs-match.consumer'

describe('CommitUpsertEpcsMatchConsumer', () => {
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
})
