import { MoSwapConcurrencyException } from '@modules/finished-goods/application/ports/mo-swap-unit-of-work.port'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { ExcessInboundOrderException } from '@modules/finished-goods/domain/exceptions/excess-order.exception'
import {
	MismatchingMoSpecsException,
	MismatchingSizeNumberException
} from '@modules/finished-goods/domain/exceptions/mo-exchange-tx.exception'
import { MoExchangeTransaction } from '@modules/finished-goods/domain/models/mo-exchange-transaction.model'
import { ExchangeMoRmCommand } from '../impl/exchange-mo-rm.command'
import { ExchangeMoRmHandler } from './exchange-mo-rm.handler'

describe('ExchangeMoRmHandler', () => {
	const read = {
		candidates: [
			{
				epc: 'EPC-1',
				mo_no: 'SOURCE',
				factory_shoes_style: 'style',
				color_sn: 'color',
				size_numcode: '8',
				status: FinishedGoodsEpcStatus.SCANNING,
				previous_status: FinishedGoodsEpcStatus.IN_STOCK,
				revision: 1
			}
		],
		snapshot: {
			epcs: [
				{
					epc: 'EPC-1',
					mo_no: 'SOURCE',
					size_numcode: '8',
					status: FinishedGoodsEpcStatus.SCANNING,
					previous_status: FinishedGoodsEpcStatus.IN_STOCK,
					revision: 1
				}
			],
			matches: [{ epc: 'EPC-1', mo_no: 'SOURCE', revision: 1 }],
			orders: [
				{
					mo_no: 'SOURCE',
					revision: 1,
					size_ledger: {
						'8': { order_qty: 10, stocked_in_qty: 1, total_recall_tx: 0, total_return_tx: 0 }
					}
				},
				{
					mo_no: 'TARGET',
					revision: 1,
					size_ledger: {
						'8': { order_qty: 10, stocked_in_qty: 0, total_recall_tx: 0, total_return_tx: 0 }
					}
				}
			],
			audit: { year_month: '2026-01', records: [] }
		}
	}

	const targetMo = {
		mo_no: 'TARGET',
		factory_shoes_style: 'style',
		color_sn: 'color',
		sizes: [{ size_numcode: '8' }]
	}

	function createHandler(readResult = read) {
		const actions: string[] = []
		const unitOfWork = {
			loadExchange: jest.fn().mockResolvedValue(readResult),
			commit: jest.fn(async () => void actions.push('uow-commit'))
		}
		const aggregateCommits: jest.Mock[] = []
		const eventPublisher = {
			mergeObjectContext: jest.fn((aggregate: MoExchangeTransaction) => {
				actions.push('merge-event-context')
				const commit = jest.fn(() => void actions.push('publish-event'))
				Object.assign(aggregate, { commit })
				aggregateCommits.push(commit)
				return aggregate
			})
		}
		const orderRepository = {
			getOneRawManufacturingOrder: jest.fn().mockResolvedValue(targetMo)
		}
		return {
			handler: new ExchangeMoRmHandler(unitOfWork as never, orderRepository as never, eventPublisher as never),
			unitOfWork,
			orderRepository,
			eventPublisher,
			aggregateCommits,
			actions
		}
	}

	it('reloads Mongo and ERP snapshots after a conflict and publishes only the committed aggregate', async () => {
		const { handler, unitOfWork, orderRepository, eventPublisher, aggregateCommits, actions } = createHandler()
		unitOfWork.commit
			.mockRejectedValueOnce(new MoSwapConcurrencyException())
			.mockImplementationOnce(async () => void actions.push('uow-commit'))

		await handler.execute(new ExchangeMoRmCommand('device', ['SOURCE'], 'TARGET'))

		expect(unitOfWork.loadExchange).toHaveBeenCalledTimes(2)
		expect(orderRepository.getOneRawManufacturingOrder).toHaveBeenCalledTimes(2)
		expect(unitOfWork.commit).toHaveBeenCalledTimes(2)
		expect(eventPublisher.mergeObjectContext).toHaveBeenCalledTimes(1)
		expect(aggregateCommits).toHaveLength(1)
		expect(aggregateCommits[0]).toHaveBeenCalledTimes(1)
		expect(actions).toEqual(['uow-commit', 'merge-event-context', 'publish-event'])
	})

	it('BR-01: re-evaluates capacity after a conflict and does not publish a rejected plan', async () => {
		const fullTargetSnapshot = {
			...read,
			snapshot: {
				...read.snapshot,
				orders: read.snapshot.orders.map((order) =>
					order.mo_no === 'TARGET'
						? {
								...order,
								size_ledger: {
									'8': {
										order_qty: 1,
										stocked_in_qty: 1,
										total_recall_tx: 0,
										total_return_tx: 0
									}
								}
							}
						: order
				)
			}
		}
		const { handler, unitOfWork, eventPublisher } = createHandler()
		unitOfWork.loadExchange.mockResolvedValueOnce(read).mockResolvedValueOnce(fullTargetSnapshot)
		unitOfWork.commit.mockRejectedValueOnce(new MoSwapConcurrencyException())

		await expect(handler.execute(new ExchangeMoRmCommand('device', ['SOURCE'], 'TARGET'))).rejects.toBeInstanceOf(
			ExcessInboundOrderException
		)
		expect(unitOfWork.loadExchange).toHaveBeenCalledTimes(2)
		expect(unitOfWork.commit).toHaveBeenCalledTimes(1)
		expect(eventPublisher.mergeObjectContext).not.toHaveBeenCalled()
	})

	it('stops after three conflicts without publishing an event', async () => {
		const { handler, unitOfWork, orderRepository, eventPublisher } = createHandler()
		const conflict = new MoSwapConcurrencyException()
		unitOfWork.commit.mockRejectedValue(conflict)

		await expect(handler.execute(new ExchangeMoRmCommand('device', ['SOURCE'], 'TARGET'))).rejects.toBe(conflict)
		expect(unitOfWork.loadExchange).toHaveBeenCalledTimes(3)
		expect(orderRepository.getOneRawManufacturingOrder).toHaveBeenCalledTimes(3)
		expect(eventPublisher.mergeObjectContext).not.toHaveBeenCalled()
	})

	it('does not retry unrelated persistence errors', async () => {
		const { handler, unitOfWork, eventPublisher } = createHandler()
		const failure = new Error('database unavailable')
		unitOfWork.commit.mockRejectedValue(failure)

		await expect(handler.execute(new ExchangeMoRmCommand('device', ['SOURCE'], 'TARGET'))).rejects.toBe(failure)
		expect(unitOfWork.loadExchange).toHaveBeenCalledTimes(1)
		expect(eventPublisher.mergeObjectContext).not.toHaveBeenCalled()
	})

	it('BR-03: preserves domain validation failures without attempting persistence', async () => {
		const { handler, unitOfWork, eventPublisher } = createHandler({
			...read,
			candidates: [{ ...read.candidates[0], factory_shoes_style: 'different-style' }]
		})

		await expect(handler.execute(new ExchangeMoRmCommand('device', ['SOURCE'], 'TARGET'))).rejects.toBeInstanceOf(
			MismatchingMoSpecsException
		)
		expect(unitOfWork.commit).not.toHaveBeenCalled()
		expect(eventPublisher.mergeObjectContext).not.toHaveBeenCalled()
	})

	it('BR-03: rejects a target ledger missing the EPC size before persisting or publishing', async () => {
		const snapshot = {
			...read,
			snapshot: {
				...read.snapshot,
				orders: read.snapshot.orders.map((order) =>
					order.mo_no === 'TARGET' ? { ...order, size_ledger: {} } : order
				)
			}
		}
		const { handler, unitOfWork, eventPublisher } = createHandler(snapshot)

		await expect(handler.execute(new ExchangeMoRmCommand('device', ['SOURCE'], 'TARGET'))).rejects.toBeInstanceOf(
			MismatchingSizeNumberException
		)
		expect(unitOfWork.commit).not.toHaveBeenCalled()
		expect(eventPublisher.mergeObjectContext).not.toHaveBeenCalled()
	})
})
