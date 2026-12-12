import { CdcWatcherService } from '../cdc-watcher.service'

describe('CDC echo replay isolation', () => {
	it('uses non-consuming marker lookup only for the opted-in handler', async () => {
		const echo = {
			findOrigins: jest.fn().mockResolvedValue(new Set(['marker'])),
			consumeManyIfOrigin: jest.fn().mockResolvedValue(new Set(['marker']))
		}
		const watcher = new CdcWatcherService({} as never, {} as never, echo as never, {} as never)
		const row = {
			__$operation: 4,
			__$start_lsn: Buffer.from('01', 'hex'),
			__$command_id: Buffer.from('01', 'hex'),
			__origin_changed: 1,
			sync_id: 'marker'
		}
		const options = {
			dataSourceToken: 'source',
			schema: 'dbo',
			sourceName: 'table',
			pollIntervalMs: 1000,
			originMarkerColumn: 'sync_id',
			replayableEchoMarkers: true
		}

		await watcher['filterEchoes']([row], options, false)
		await watcher['filterEchoes']([row], options, false)
		expect(echo.findOrigins).toHaveBeenCalledTimes(2)
		expect(echo.consumeManyIfOrigin).not.toHaveBeenCalled()

		await watcher['filterEchoes']([row], { ...options, replayableEchoMarkers: false }, false)
		expect(echo.consumeManyIfOrigin).toHaveBeenCalledTimes(1)
	})

	it('reads ordered all-changes rather than collapsing an echo and a later external update', async () => {
		const redis = {
			set: jest.fn().mockResolvedValue('OK'),
			get: jest.fn().mockResolvedValue(null),
			eval: jest.fn().mockResolvedValue(1)
		}
		const query = jest.fn().mockResolvedValue([])
		const watcher = new CdcWatcherService({} as never, redis as never, {} as never, {} as never)
		watcher['resolveDataSource'] = jest.fn().mockReturnValue({ query })
		watcher['getLsnRange'] = jest
			.fn()
			.mockResolvedValue({ fromLsn: Buffer.from('01', 'hex'), maxLsn: Buffer.from('02', 'hex') })
		watcher['resolveWindow'] = jest.fn().mockResolvedValue({ toLsn: Buffer.from('02', 'hex'), hasMore: false })
		watcher['getSupportsNetChanges'] = jest.fn().mockResolvedValue(true)

		await watcher.watchTable({
			options: {
				dataSourceToken: 'source',
				schema: 'dbo',
				sourceName: 'table',
				pollIntervalMs: 1000,
				originMarkerColumn: 'sync_id',
				replayableEchoMarkers: true
			},
			instance: { handle: jest.fn() }
		})

		expect(query.mock.calls[0][0]).toContain('fn_cdc_get_all_changes_')
		expect(query.mock.calls[0][0]).toMatch(/ORDER BY __\$start_lsn,\s*__\$seqval/)
		expect(query.mock.calls[0][0]).not.toContain('__$command_id')
	})

	it('preserves the order of repeated EPC changes in the same SQL transaction', async () => {
		const redis = {
			set: jest.fn().mockResolvedValue('OK'),
			get: jest.fn().mockResolvedValue(null),
			eval: jest.fn().mockResolvedValue(1)
		}
		const lsn = Buffer.from('01', 'hex')
		const query = jest.fn().mockResolvedValue([
			{ __$operation: 4, __$start_lsn: lsn, __$seqval: Buffer.from('01', 'hex'), EPC_Code: 'E1', mo_no: 'A' },
			{ __$operation: 2, __$start_lsn: lsn, __$seqval: Buffer.from('02', 'hex'), EPC_Code: 'E2', mo_no: 'B' },
			{ __$operation: 4, __$start_lsn: lsn, __$seqval: Buffer.from('03', 'hex'), EPC_Code: 'E1', mo_no: 'C' }
		])
		const handle = jest.fn().mockResolvedValue(undefined)
		const watcher = new CdcWatcherService({} as never, redis as never, {} as never, {} as never)
		watcher['resolveDataSource'] = jest.fn().mockReturnValue({ query })
		watcher['getLsnRange'] = jest.fn().mockResolvedValue({ fromLsn: lsn, maxLsn: lsn })
		watcher['resolveWindow'] = jest.fn().mockResolvedValue({ toLsn: lsn, hasMore: false })

		await watcher.watchTable({
			options: {
				dataSourceToken: 'source',
				schema: 'dbo',
				sourceName: 'table',
				pollIntervalMs: 1000,
				replayableEchoMarkers: true
			},
			instance: { handle }
		})

		expect(handle.mock.calls.map(([context]) => context.changes[0])).toEqual([
			{ operation: 'update', lsn: '01', sequence: '01', data: [{ EPC_Code: 'E1', mo_no: 'A' }] },
			{ operation: 'insert', lsn: '01', sequence: '02', data: [{ EPC_Code: 'E2', mo_no: 'B' }] },
			{ operation: 'update', lsn: '01', sequence: '03', data: [{ EPC_Code: 'E1', mo_no: 'C' }] }
		])
	})

	it('stops without advancing the checkpoint when a replayable change fails', async () => {
		const redis = {
			set: jest.fn().mockResolvedValue('OK'),
			get: jest.fn().mockResolvedValue(null),
			eval: jest.fn().mockResolvedValue(1)
		}
		const lsn = Buffer.from('01', 'hex')
		const query = jest.fn().mockResolvedValue([
			{ __$operation: 4, __$start_lsn: lsn, __$seqval: lsn, EPC_Code: 'E1' },
			{ __$operation: 4, __$start_lsn: lsn, __$seqval: lsn, EPC_Code: 'E2' }
		])
		const handle = jest.fn().mockRejectedValueOnce(new Error('handler failure'))
		const quarantine = { insertMany: jest.fn().mockResolvedValue(undefined) }
		const watcher = new CdcWatcherService({} as never, redis as never, {} as never, quarantine as never)
		watcher['resolveDataSource'] = jest.fn().mockReturnValue({ query })
		watcher['getLsnRange'] = jest.fn().mockResolvedValue({ fromLsn: lsn, maxLsn: lsn })
		watcher['resolveWindow'] = jest.fn().mockResolvedValue({ toLsn: lsn, hasMore: false })

		const outcome = await watcher.watchTable({
			options: {
				dataSourceToken: 'source',
				schema: 'dbo',
				sourceName: 'table',
				pollIntervalMs: 1000,
				replayableEchoMarkers: true
			},
			instance: { handle }
		})

		expect(outcome).toBe('error')
		expect(handle).toHaveBeenCalledTimes(1)
		expect(redis.set.mock.calls.some(([key]) => key.startsWith('cdc:checkpoint:'))).toBe(false)
	})

	it('stops before the next change if the replayable poll loses its lock', async () => {
		const redis = {
			set: jest.fn().mockResolvedValue('OK'),
			get: jest.fn().mockResolvedValue(null),
			eval: jest.fn().mockResolvedValue(1)
		}
		const lsn = Buffer.from('01', 'hex')
		const query = jest.fn().mockResolvedValue([
			{ __$operation: 4, __$start_lsn: lsn, __$seqval: lsn, EPC_Code: 'E1' },
			{ __$operation: 4, __$start_lsn: lsn, __$seqval: lsn, EPC_Code: 'E2' }
		])
		const handle = jest.fn().mockResolvedValue(undefined)
		const watcher = new CdcWatcherService({} as never, redis as never, {} as never, {} as never)
		watcher['resolveDataSource'] = jest.fn().mockReturnValue({ query })
		watcher['getLsnRange'] = jest.fn().mockResolvedValue({ fromLsn: lsn, maxLsn: lsn })
		watcher['resolveWindow'] = jest.fn().mockResolvedValue({ toLsn: lsn, hasMore: false })
		watcher['renewLock'] = jest
			.fn()
			.mockResolvedValueOnce(true)
			.mockResolvedValueOnce(true)
			.mockResolvedValueOnce(false)

		const outcome = await watcher.watchTable({
			options: {
				dataSourceToken: 'source',
				schema: 'dbo',
				sourceName: 'table',
				pollIntervalMs: 1000,
				replayableEchoMarkers: true
			},
			instance: { handle }
		})

		expect(outcome).toBe('busy')
		expect(handle).toHaveBeenCalledTimes(1)
		expect(redis.set.mock.calls.some(([key]) => key.startsWith('cdc:checkpoint:'))).toBe(false)
	})

	it('does not save a replayable checkpoint after losing its lock at the checkpoint boundary', async () => {
		const redis = {
			set: jest.fn().mockResolvedValue('OK'),
			get: jest.fn().mockResolvedValue(null),
			eval: jest
				.fn()
				.mockImplementation((_script: string, keyCount: number) => Promise.resolve(keyCount === 2 ? 0 : 1))
		}
		const lsn = Buffer.from('01', 'hex')
		const query = jest.fn().mockResolvedValue([])
		const watcher = new CdcWatcherService({} as never, redis as never, {} as never, {} as never)
		watcher['resolveDataSource'] = jest.fn().mockReturnValue({ query })
		watcher['getLsnRange'] = jest.fn().mockResolvedValue({ fromLsn: lsn, maxLsn: lsn })
		watcher['resolveWindow'] = jest.fn().mockResolvedValue({ toLsn: lsn, hasMore: false })
		watcher['renewLock'] = jest.fn().mockResolvedValue(true)

		const outcome = await watcher.watchTable({
			options: {
				dataSourceToken: 'source',
				schema: 'dbo',
				sourceName: 'table',
				pollIntervalMs: 1000,
				replayableEchoMarkers: true
			},
			instance: { handle: jest.fn() }
		})

		expect(outcome).toBe('busy')
		expect(redis.set.mock.calls.some(([key]) => key.startsWith('cdc:checkpoint:'))).toBe(false)
		expect(redis.eval).toHaveBeenCalledWith(
			expect.any(String),
			2,
			expect.stringContaining('cdc:lock:'),
			expect.stringContaining('cdc:checkpoint:'),
			expect.any(String),
			'01'
		)
	})

	it('rejects a replayable row without a stable SQL sequence before calling the handler', async () => {
		const redis = {
			set: jest.fn().mockResolvedValue('OK'),
			get: jest.fn().mockResolvedValue(null),
			eval: jest.fn().mockResolvedValue(1)
		}
		const lsn = Buffer.from('01', 'hex')
		const query = jest.fn().mockResolvedValue([{ __$operation: 4, __$start_lsn: lsn, EPC_Code: 'E1' }])
		const handle = jest.fn()
		const watcher = new CdcWatcherService({} as never, redis as never, {} as never, {} as never)
		watcher['resolveDataSource'] = jest.fn().mockReturnValue({ query })
		watcher['getLsnRange'] = jest.fn().mockResolvedValue({ fromLsn: lsn, maxLsn: lsn })
		watcher['resolveWindow'] = jest.fn().mockResolvedValue({ toLsn: lsn, hasMore: false })

		const outcome = await watcher.watchTable({
			options: {
				dataSourceToken: 'source',
				schema: 'dbo',
				sourceName: 'table',
				pollIntervalMs: 1000,
				replayableEchoMarkers: true
			},
			instance: { handle }
		})

		expect(outcome).toBe('error')
		expect(handle).not.toHaveBeenCalled()
		expect(redis.set.mock.calls.some(([key]) => key.startsWith('cdc:checkpoint:'))).toBe(false)
	})

	it('does not reacquire an expired lock while processing replayable CDC', async () => {
		const redis = {
			eval: jest
				.fn()
				.mockImplementation((script: string) => Promise.resolve(script.includes('if not current') ? 1 : 0))
		}
		const watcher = new CdcWatcherService({} as never, redis as never, {} as never, {} as never)

		await expect(watcher['renewLock']({ key: 'lock', token: 'token', ttlMs: 1000 }, true)).resolves.toBe(false)
	})

	it('fails rather than skipping lost CDC changes when a replayable checkpoint exceeds retention', async () => {
		const watcher = new CdcWatcherService({} as never, {} as never, {} as never, {} as never)
		const dataSource = {
			query: jest.fn().mockResolvedValue([
				{
					min_lsn: Buffer.from('05', 'hex'),
					max_lsn: Buffer.from('09', 'hex'),
					next_lsn: Buffer.from('02', 'hex')
				}
			])
		}

		await expect(
			watcher['getLsnRange'](dataSource as never, 'dbo_table', Buffer.from('01', 'hex'), true)
		).rejects.toThrow('CDC checkpoint is older than the retention window')
	})
})
