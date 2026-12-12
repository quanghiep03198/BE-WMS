import type { MoSwapPlan } from '../../../domain/models/mo-swap-plan'
import {
	MoSwapConcurrencyException,
	type IMoSwapUnitOfWork,
	type MoSwapRead
} from '../../ports/mo-swap-unit-of-work.port'
import { MoSwapExecutor } from '../mo-swap-executor'

describe('MO swap optimistic retry', () => {
	const read = (revision: number): MoSwapRead => ({
		candidates: [],
		snapshot: {
			epcs: [],
			matches: [],
			orders: [{ mo_no: 'TARGET', revision, size_ledger: {} }],
			audit: { year_month: '2026-01', records: [] }
		}
	})
	const intent = {
		kind: 'exchange' as const,
		operation_id: 'operation',
		target_mo: 'TARGET',
		epcs: [],
		history_sizes: []
	}
	const prepare = (data: MoSwapRead) => ({
		plan: {
			epcs: [],
			epc_changes: [],
			match_changes: [],
			orders: data.snapshot.orders,
			ledger: [],
			target_mo: 'TARGET',
			history_sizes: [],
			audit: []
		} satisfies MoSwapPlan,
		intent,
		result: data.snapshot.orders[0].revision
	})
	const setup = () => {
		const commit = jest.fn()
		const uow: IMoSwapUnitOfWork = { commit, loadExchange: jest.fn(), loadUpsert: jest.fn() }
		return { executor: new MoSwapExecutor(uow), commit }
	}

	it('reloads and rebuilds the plan after a conflict before returning the committed result', async () => {
		const { executor, commit } = setup()
		const load = jest.fn().mockResolvedValueOnce(read(1)).mockResolvedValueOnce(read(2))
		commit.mockRejectedValueOnce(new MoSwapConcurrencyException()).mockResolvedValueOnce(undefined)

		await expect(executor.execute(load, prepare)).resolves.toBe(2)
		expect(commit.mock.calls.map(([plan]) => plan.orders[0].revision)).toEqual([1, 2])
		expect(load).toHaveBeenCalledTimes(2)
	})

	it('awaits fresh external target data before rebuilding each conflicted plan', async () => {
		const { executor, commit } = setup()
		const load = jest.fn().mockResolvedValueOnce(read(1)).mockResolvedValueOnce(read(2))
		const getTarget = jest.fn().mockResolvedValueOnce('target-1').mockResolvedValueOnce('target-2')
		const prepareWithTarget = async (data: MoSwapRead) => {
			const target = await getTarget()
			return { ...prepare(data), result: target }
		}
		commit.mockRejectedValueOnce(new MoSwapConcurrencyException()).mockResolvedValueOnce(undefined)

		await expect(executor.execute(load, prepareWithTarget)).resolves.toBe('target-2')
		expect(getTarget).toHaveBeenCalledTimes(2)
		expect(commit.mock.calls.map(([plan]) => plan.orders[0].revision)).toEqual([1, 2])
	})

	it('returns the last conflict after three attempts', async () => {
		const { executor, commit } = setup()
		const conflict = new MoSwapConcurrencyException()
		const load = jest.fn().mockResolvedValue(read(1))
		commit.mockRejectedValue(conflict)

		await expect(executor.execute(load, prepare)).rejects.toBe(conflict)
		expect(load).toHaveBeenCalledTimes(3)
		expect(commit).toHaveBeenCalledTimes(3)
	})

	it('stops if fresh domain planning rejects the retried snapshot', async () => {
		const { executor, commit } = setup()
		const load = jest.fn().mockResolvedValueOnce(read(1)).mockResolvedValueOnce(read(2))
		const domainError = new Error('capacity exceeded')
		commit.mockRejectedValueOnce(new MoSwapConcurrencyException())
		const replan = jest
			.fn(prepare)
			.mockImplementationOnce(prepare)
			.mockImplementationOnce(() => {
				throw domainError
			})

		await expect(executor.execute(load, replan)).rejects.toBe(domainError)
		expect(commit).toHaveBeenCalledTimes(1)
	})

	it('does not commit or retry when refreshing the external target fails', async () => {
		const { executor, commit } = setup()
		const load = jest.fn().mockResolvedValue(read(1))
		const error = new Error('ERP unavailable')

		await expect(
			executor.execute(load, async () => {
				throw error
			})
		).rejects.toBe(error)
		expect(load).toHaveBeenCalledTimes(1)
		expect(commit).not.toHaveBeenCalled()
	})

	it('does not retry unrelated persistence errors', async () => {
		const { executor, commit } = setup()
		const load = jest.fn().mockResolvedValue(read(1))
		const error = new Error('unavailable')
		commit.mockRejectedValue(error)

		await expect(executor.execute(load, prepare)).rejects.toBe(error)
		expect(load).toHaveBeenCalledTimes(1)
	})
})
