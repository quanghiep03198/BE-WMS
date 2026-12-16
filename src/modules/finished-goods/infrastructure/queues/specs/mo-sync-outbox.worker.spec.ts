import { Logger } from '@nestjs/common'
import type { QueryRunner } from 'typeorm'
import { SqlServerQueryRunner } from 'typeorm/driver/sqlserver/SqlServerQueryRunner.js'

import type { MoSyncIntent } from '@modules/finished-goods/application/ports/mo-swap-unit-of-work.port'
import { MO_SYNC_LOCK_RESOURCE } from '../../persistence/mssql/mo-sync-lock'
import { FinishedGoodsAuditRepository } from '../../persistence/mssql/repositories/finished-goods-audit.repository'
import { MoSyncOutboxWorker } from '../mo-sync-outbox.worker'

describe('MO sync outbox worker', () => {
	const first = {
		_id: 'operation-1',
		type: 'intent',
		sequence: 1,
		operation_id: 'operation-1',
		kind: 'exchange' as const,
		target_mo: 'MO-1',
		epcs: [{ epc: 'EPC-1', sync_id: 'marker-1' }],
		history_sizes: [{ epc: 'EPC-1', size_numcode: '8' }]
	}
	const second = { ...first, _id: 'operation-2', operation_id: 'operation-2', sequence: 2 }

	function setup() {
		const actions: string[] = []
		const runner = {
			connect: jest.fn(async () => void actions.push('connect')),
			query: jest.fn(async (sql: string) => {
				if (sql.includes('sp_getapplock')) {
					actions.push('lock')
					return [{ result: 0 }]
				}
				return []
			}),
			startTransaction: jest.fn(async () => void actions.push('begin')),
			commitTransaction: jest.fn(async () => void actions.push('commit')),
			rollbackTransaction: jest.fn(async () => void actions.push('rollback')),
			release: jest.fn(async () => void actions.push('release'))
		}
		const dataSource = { createQueryRunner: jest.fn().mockReturnValue(runner) }
		const outbox = {
			getHead: jest.fn(),
			acknowledge: jest.fn<Promise<void>, [typeof first]>(async () => void actions.push('ack')),
			defer: jest.fn(async () => void actions.push('defer'))
		}
		const echo = {
			registerOrigins: jest.fn<Promise<void>, [string, string, string, string[]]>(
				async () => void actions.push('register')
			)
		}
		const sql = {
			applyMoSyncIntent: jest.fn<Promise<void>, [MoSyncIntent, QueryRunner]>(async () => void actions.push('apply'))
		}
		const worker = new MoSyncOutboxWorker(dataSource as never, outbox as never, echo as never, sql)
		return { worker, runner, outbox, echo, sql, actions }
	}

	it('uses a transaction-bound SQL Server request only while the transaction is active', async () => {
		const parents: unknown[] = []
		const transaction = {
			begin: (callback: (error?: Error) => void) => callback(),
			commit: (callback: (error?: Error) => void) => callback()
		}
		const pool = { transaction: () => transaction }
		class Request {
			constructor(parent: unknown) {
				parents.push(parent)
			}
			query(_sql: string, callback: (error: null, result: { recordset: unknown[] }) => void) {
				callback(null, { recordset: [] })
			}
		}
		const runner = new SqlServerQueryRunner(
			{
				connection: { logger: { logQuery: jest.fn() }, subscribers: [] },
				options: {},
				mssql: { Request },
				obtainMasterConnection: jest.fn().mockResolvedValue(pool)
			} as never,
			'master'
		)

		await runner.connect()
		await runner.query('SELECT 1')
		await runner.startTransaction()
		await runner.query('SELECT 2')
		await runner.commitTransaction()
		await runner.query('SELECT 3')
		await runner.release()

		expect(parents).toEqual([pool, transaction, pool])
	})

	it('locks and processes each head inside its SQL transaction before acknowledgement', async () => {
		const { worker, runner, outbox, actions } = setup()
		outbox.getHead.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(null)

		await worker.flush()

		expect(actions).toEqual([
			'connect',
			'begin',
			'lock',
			'register',
			'apply',
			'commit',
			'ack',
			'begin',
			'lock',
			'register',
			'apply',
			'commit',
			'ack',
			'begin',
			'lock',
			'rollback',
			'release'
		])
		expect(outbox.acknowledge.mock.calls.map(([item]) => item.operation_id)).toEqual(['operation-1', 'operation-2'])
		expect(runner.query.mock.calls[0][0]).toContain("@LockOwner = 'Transaction'")
		expect(runner.query.mock.calls[0][1]).toEqual([MO_SYNC_LOCK_RESOURCE])
	})

	it('does not process a later intent after the head fails', async () => {
		const { worker, outbox, sql, actions } = setup()
		outbox.getHead.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
		sql.applyMoSyncIntent.mockRejectedValueOnce(new Error('SQL failed'))

		await worker.flush()

		expect(outbox.getHead).toHaveBeenCalledTimes(1)
		expect(outbox.acknowledge).not.toHaveBeenCalled()
		expect(outbox.defer).toHaveBeenCalledWith(first)
		expect(actions).toContain('rollback')
		expect(actions.slice(-2)).toEqual(['defer', 'release'])
	})

	it('registers the exact per-EPC markers written by the SQL intent', async () => {
		const intent = {
			...first,
			epcs: [
				{ epc: 'EPC-1', sync_id: 'marker-1' },
				{ epc: 'EPC-2', sync_id: 'marker-2' }
			],
			history_sizes: [
				{ epc: 'EPC-1', size_numcode: '8' },
				{ epc: 'EPC-2', size_numcode: '9' }
			]
		}
		const runner = {
			connect: jest.fn().mockResolvedValue(undefined),
			query: jest.fn(async (sql: string, _params: unknown[] = []) =>
				sql.includes('sp_getapplock') ? [{ result: 0 }] : []
			),
			startTransaction: jest.fn().mockResolvedValue(undefined),
			commitTransaction: jest.fn().mockResolvedValue(undefined),
			rollbackTransaction: jest.fn().mockResolvedValue(undefined),
			release: jest.fn().mockResolvedValue(undefined)
		}
		const outbox = {
			getHead: jest.fn().mockResolvedValueOnce(intent).mockResolvedValueOnce(null),
			acknowledge: jest.fn().mockResolvedValue(undefined),
			defer: jest.fn().mockResolvedValue(undefined)
		}
		const echo = { registerOrigins: jest.fn().mockResolvedValue(undefined) }
		const sql = new FinishedGoodsAuditRepository({} as never)
		const worker = new MoSyncOutboxWorker(
			{ createQueryRunner: () => runner } as never,
			outbox as never,
			echo as never,
			sql
		)

		await worker.flush()

		const [encodedRows] = runner.query.mock.calls[1][1]
		if (typeof encodedRows !== 'string') throw new Error('Expected serialized exchange rows')
		const writtenRows = JSON.parse(encodedRows) as Array<{
			epc: string
			sync_id: string
		}>
		expect(echo.registerOrigins.mock.calls[0][3]).toEqual(['marker-1', 'marker-2'])
		expect(writtenRows.map(({ epc, sync_id }) => ({ epc, sync_id }))).toEqual([
			{ epc: 'EPC-1', sync_id: 'marker-1' },
			{ epc: 'EPC-2', sync_id: 'marker-2' }
		])
	})

	it('identifies a deferred intent and failure stage without logging SQL error details', async () => {
		const log = jest.spyOn(Logger.prototype, 'error').mockImplementation()
		const { worker, outbox, sql } = setup()
		outbox.getHead.mockResolvedValueOnce(first)
		sql.applyMoSyncIntent.mockRejectedValueOnce(new Error('sensitive SQL parameter'))

		await worker.flush()

		expect(log).toHaveBeenCalledWith(expect.stringContaining('operation-1'))
		expect(log).toHaveBeenCalledWith(expect.stringContaining('write'))
		expect(log.mock.calls.flat().join(' ')).not.toContain('sensitive SQL parameter')
		log.mockRestore()
	})

	it('defers the head and reports a rollback failure without processing a later intent', async () => {
		const { worker, runner, outbox, sql } = setup()
		const rollbackError = new Error('rollback failed')
		outbox.getHead.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
		sql.applyMoSyncIntent.mockRejectedValueOnce(new Error('SQL failed'))
		runner.rollbackTransaction.mockRejectedValueOnce(rollbackError)

		await expect(worker.flush()).rejects.toBe(rollbackError)
		expect(outbox.defer).toHaveBeenCalledWith(first)
		expect(outbox.acknowledge).not.toHaveBeenCalled()
		expect(outbox.getHead).toHaveBeenCalledTimes(1)
		expect(runner.release).toHaveBeenCalledTimes(1)
	})

	it('reports both rollback and defer failures', async () => {
		const { worker, runner, outbox, sql } = setup()
		const rollbackError = new Error('rollback failed')
		const deferError = new Error('defer failed')
		outbox.getHead.mockResolvedValueOnce(first)
		sql.applyMoSyncIntent.mockRejectedValueOnce(new Error('SQL failed'))
		runner.rollbackTransaction.mockRejectedValueOnce(rollbackError)
		outbox.defer.mockRejectedValueOnce(deferError)

		await expect(worker.flush()).rejects.toMatchObject({
			errors: [rollbackError, deferError]
		})
		expect(outbox.acknowledge).not.toHaveBeenCalled()
		expect(runner.release).toHaveBeenCalledTimes(1)
	})

	it('does not read the outbox when another instance holds the transaction lock', async () => {
		const { worker, runner, outbox } = setup()
		runner.query.mockResolvedValueOnce([{ result: -1 }])

		await expect(worker.flush()).rejects.toThrow('Unable to acquire MO sync lock')
		expect(outbox.getHead).not.toHaveBeenCalled()
		expect(runner.rollbackTransaction).toHaveBeenCalledTimes(1)
		expect(runner.release).toHaveBeenCalledTimes(1)
	})

	it('rolls back without writing SQL if marker registration fails', async () => {
		const { worker, runner, outbox, echo, sql } = setup()
		outbox.getHead.mockResolvedValueOnce(first)
		echo.registerOrigins.mockRejectedValueOnce(new Error('Redis unavailable'))

		await worker.flush()

		expect(runner.rollbackTransaction).toHaveBeenCalledTimes(1)
		expect(sql.applyMoSyncIntent).not.toHaveBeenCalled()
		expect(outbox.acknowledge).not.toHaveBeenCalled()
		expect(outbox.defer).toHaveBeenCalledWith(first)
	})

	it('retries the same intent and markers after SQL commit but before Mongo acknowledgement', async () => {
		const { worker, outbox, echo, sql } = setup()
		outbox.getHead.mockResolvedValueOnce(first).mockResolvedValueOnce(first).mockResolvedValueOnce(null)
		outbox.acknowledge.mockRejectedValueOnce(new Error('Mongo unavailable'))

		await worker.flush()
		await worker.flush()

		expect(sql.applyMoSyncIntent).toHaveBeenCalledTimes(2)
		expect(echo.registerOrigins.mock.calls.map((call) => call[3])).toEqual([['marker-1'], ['marker-1']])
		expect(outbox.defer).toHaveBeenCalledWith(first)
		expect(outbox.acknowledge).toHaveBeenCalledTimes(2)
	})

	it('replays the head before a later intent if another worker runs before acknowledgement', async () => {
		const firstWorker = setup()
		const other = setup()
		const next = {
			...second,
			target_mo: 'MO-2',
			epcs: [{ epc: 'EPC-1', sync_id: 'marker-2' }]
		}
		const pending = [first, next]
		const applied: string[] = []
		let notifyAck: () => void = () => undefined
		let releaseAck: () => void = () => undefined
		const ackStarted = new Promise<void>((resolve) => (notifyAck = resolve))
		const waitForAck = new Promise<void>((resolve) => (releaseAck = resolve))
		let blockFirstAck = true
		firstWorker.outbox.getHead.mockImplementation(async () => pending[0] ?? null)
		firstWorker.outbox.acknowledge.mockImplementation(async (item) => {
			if (blockFirstAck) {
				blockFirstAck = false
				notifyAck()
				await waitForAck
			}
			if (pending[0]?._id !== item._id) throw new Error('intent already acknowledged')
			pending.shift()
		})
		firstWorker.outbox.defer.mockRejectedValue(new Error('intent already acknowledged'))
		firstWorker.sql.applyMoSyncIntent.mockImplementation(async (item) => {
			applied.push(item.operation_id)
		})
		const otherWorker = new MoSyncOutboxWorker(
			{ createQueryRunner: () => other.runner } as never,
			firstWorker.outbox as never,
			firstWorker.echo as never,
			firstWorker.sql
		)

		const firstRun = firstWorker.worker.flush()
		await ackStarted
		await otherWorker.flush()
		releaseAck()

		await expect(firstRun).rejects.toThrow('intent already acknowledged')
		expect(applied).toEqual(['operation-1', 'operation-1', 'operation-2'])
		expect(pending).toEqual([])
	})

	it('does not acknowledge an intent when the SQL transaction commit fails', async () => {
		const { worker, runner, outbox } = setup()
		outbox.getHead.mockResolvedValueOnce(first)
		runner.commitTransaction.mockRejectedValueOnce(new Error('SQL commit failed'))

		await worker.flush()

		expect(outbox.acknowledge).not.toHaveBeenCalled()
		expect(runner.rollbackTransaction).toHaveBeenCalledTimes(1)
		expect(outbox.defer).toHaveBeenCalledWith(first)
	})

	it('does not acquire or process a later intent when the earliest is not due', async () => {
		const { worker, runner, outbox, sql } = setup()
		outbox.getHead.mockResolvedValueOnce({ ...first, next_attempt_at: new Date('2999-01-01T00:00:00Z') })

		await worker.flush()

		expect(outbox.getHead).toHaveBeenCalledTimes(1)
		expect(sql.applyMoSyncIntent).not.toHaveBeenCalled()
		expect(outbox.acknowledge).not.toHaveBeenCalled()
		expect(runner.rollbackTransaction).toHaveBeenCalledTimes(1)
	})
})
