import { Propagation, TransactionHost } from '@nestjs-cls/transactional'
import { model, mongo } from 'mongoose'

import { MoSwapConcurrencyException } from '@modules/finished-goods/application/ports/mo-swap-unit-of-work.port'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import type { MoSwapPlan } from '@modules/finished-goods/domain/models/mo-swap-plan'
import { MoInventoryAuditSchema } from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema'
import { MoSwapUnitOfWorkRepository } from '../mo-swap-unit-of-work.repository'

describe('MO swap unit of work', () => {
	afterEach(() => jest.restoreAllMocks())

	const plan: MoSwapPlan = {
		epcs: [],
		epc_changes: [{ epc: 'EPC-1', expected_revision: 0, set: { mo_no: 'TARGET' } }],
		match_changes: [{ epc: 'EPC-1', expected_revision: 3, set: { mo_no: 'TARGET', old_mo_no: 'SOURCE' } }],
		orders: [
			{
				mo_no: 'TARGET',
				revision: 4,
				size_ledger: { '8': { order_qty: 10, stocked_in_qty: 5, total_recall_tx: 0, total_return_tx: 0 } }
			}
		],
		ledger: [],
		target_mo: 'TARGET',
		history_sizes: [{ epc: 'EPC-1', size_numcode: '8' }],
		audit: []
	}
	const intent = {
		operation_id: 'operation-1',
		kind: 'exchange' as const,
		target_mo: 'TARGET',
		epcs: [{ epc: 'EPC-1', sync_id: 'marker-1' }],
		history_sizes: [{ epc: 'EPC-1', size_numcode: '8' }]
	}

	function setup() {
		const session = {}
		const epc = { updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }) }
		const match = { updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }), create: jest.fn() }
		const order = { updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }) }
		const audit = {
			updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
			create: jest.fn(),
			db: { collection: () => ({ bulkWrite: jest.fn().mockResolvedValue(undefined) }) }
		}
		const outbox = {
			findOneAndUpdate: jest.fn().mockReturnValue({
				lean: () => ({ exec: jest.fn().mockResolvedValue({ sequence: 1 }) })
			}),
			create: jest.fn().mockResolvedValue(undefined)
		}
		const txHost = {
			tx: session,
			withTransaction: jest.fn(async (_propagation: unknown, _options: unknown, callback: () => Promise<unknown>) =>
				callback()
			)
		}
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue(txHost as never)
		const repository = new MoSwapUnitOfWorkRepository(
			txHost as never,
			epc as never,
			match as never,
			order as never,
			audit as never,
			outbox as never,
			{ bulkWrite: jest.fn().mockResolvedValue(undefined) } as never
		)
		return { repository, session, txHost, epc, match, order, audit, outbox }
	}

	it('writes the selected EPC, match, zero-delta target and intent in one transaction', async () => {
		const { repository, session, txHost, epc, match, order, outbox } = setup()

		await repository.commit(plan, intent)

		expect(epc.updateOne).toHaveBeenCalledWith(
			expect.objectContaining({ epc: 'EPC-1', $or: [{ revision: 0 }, { revision: { $exists: false } }] }),
			{ $set: { mo_no: 'TARGET' }, $inc: { revision: 1 } },
			{ session }
		)
		expect(match.updateOne).toHaveBeenCalledWith(
			{ epc: 'EPC-1', revision: 3 },
			{ $set: { mo_no: 'TARGET', old_mo_no: 'SOURCE' }, $inc: { revision: 1 } },
			{ session }
		)
		expect(order.updateOne).toHaveBeenCalledWith(
			{ mo_no: 'TARGET', revision: 4 },
			{ $inc: { revision: 1 } },
			{ session }
		)
		expect(outbox.findOneAndUpdate.mock.calls[0][2]).toEqual(expect.objectContaining({ session }))
		expect(outbox.create).toHaveBeenCalledWith(
			[expect.objectContaining({ _id: 'operation-1', sequence: 1, type: 'intent', ...intent })],
			{ session }
		)
		expect(txHost.withTransaction).toHaveBeenCalledWith(Propagation.RequiresNew, undefined, expect.any(Function))
	})

	it('converts a write conflict raised when the transaction commits into a concurrency exception', async () => {
		const { repository, txHost } = setup()
		const conflict = new mongo.MongoServerError({ message: 'write conflict', code: 112 })
		txHost.withTransaction.mockImplementationOnce(async (_propagation, _options, callback) => {
			await callback()
			throw conflict
		})

		await expect(repository.commit(plan, intent)).rejects.toBeInstanceOf(MoSwapConcurrencyException)
	})

	it('rejects a stale target even when its net ledger delta is zero', async () => {
		const { repository, order, outbox } = setup()
		order.updateOne.mockResolvedValue({ matchedCount: 0 })

		await expect(repository.commit(plan, intent)).rejects.toBeInstanceOf(MoSwapConcurrencyException)
		expect(outbox.create).not.toHaveBeenCalled()
	})

	it.each(['$8'])('rejects unsafe ledger key %s before issuing writes', async (size_numcode) => {
		const { repository, epc, outbox } = setup()
		const changed: MoSwapPlan = {
			...plan,
			ledger: [{ mo_no: 'TARGET', size_numcode, stocked_in_qty: 1, shipped_out_qty: 0 }]
		}

		await expect(repository.commit(changed, intent)).rejects.toThrow('Invalid MO swap ledger size')
		expect(epc.updateOne).not.toHaveBeenCalled()
		expect(outbox.create).not.toHaveBeenCalled()
	})

	it('rejects an unsafe audit default size before issuing writes', async () => {
		const { repository, epc, outbox } = setup()
		const changed: MoSwapPlan = {
			...plan,
			audit: [
				{
					mo_no: 'TARGET',
					year_month: '2026-01',
					revision: 1,
					defaults: [
						{
							size_numcode: '$8',
							order_qty: 10,
							beginning_inventory_qty: 0,
							supplemental_stocked_in_qty: 0,
							supplemental_shipped_out_qty: 0
						}
					],
					ledger: []
				}
			]
		}

		await expect(repository.commit(changed, intent)).rejects.toThrow('Invalid MO swap ledger size')
		expect(epc.updateOne).not.toHaveBeenCalled()
		expect(outbox.create).not.toHaveBeenCalled()
	})

	it('writes decimal size order and audit deltas as literal keys', async () => {
		const { repository, order, audit } = setup()
		const delta = { mo_no: 'TARGET', size_numcode: '05.5', stocked_in_qty: 1, shipped_out_qty: 1 }
		const changed: MoSwapPlan = {
			...plan,
			ledger: [delta],
			audit: [{ mo_no: 'TARGET', year_month: '2026-01', revision: 6, defaults: [], ledger: [delta] }]
		}

		await repository.commit(changed, intent)

		expect(order.updateOne.mock.calls[0][1]).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
		expect(audit.updateOne.mock.calls[0][1]).toEqual([
			{ $set: expect.objectContaining({ size_ledger: expect.objectContaining({ $let: expect.anything() }) }) }
		])
	})

	it('propagates unrelated database errors without changing their meaning', async () => {
		const { repository, epc, outbox } = setup()
		const error = new Error('database unavailable')
		epc.updateOne.mockRejectedValue(error)

		await expect(repository.commit(plan, intent)).rejects.toBe(error)
		expect(outbox.create).not.toHaveBeenCalled()
	})

	it('writes order and existing audit deltas with the same session and expected revisions', async () => {
		const { repository, session, order, audit } = setup()
		const delta = { mo_no: 'TARGET', size_numcode: '8', stocked_in_qty: 1, shipped_out_qty: 1 }
		const changed: MoSwapPlan = {
			...plan,
			ledger: [delta],
			audit: [{ mo_no: 'TARGET', year_month: '2026-01', revision: 6, defaults: [], ledger: [delta] }]
		}

		await repository.commit(changed, intent)

		expect(order.updateOne).toHaveBeenCalledWith(
			{ mo_no: 'TARGET', revision: 4 },
			{ $inc: { revision: 1, 'size_ledger.8.stocked_in_qty': 1, 'size_ledger.8.shipped_out_qty': 1 } },
			{ session }
		)
		expect(audit.updateOne).toHaveBeenCalledWith(
			{ mo_no: 'TARGET', year_month: '2026-01', revision: 6 },
			{ $set: {}, $inc: { revision: 1, 'size_ledger.8.stocked_in_qty': 1, 'size_ledger.8.shipped_out_qty': 1 } },
			{ session }
		)
	})

	it.each(['05', '05.5'])('writes missing audit defaults for size %s through Mongoose casting', async (size) => {
		const { repository, audit } = setup()
		const Audit = model(`SwapAuditSize${size.replace('.', '_')}`, MoInventoryAuditSchema)
		const write = jest.spyOn(Audit.collection, 'updateOne').mockResolvedValue({ matchedCount: 1 } as never)
		audit.updateOne.mockImplementation((filter, update, options) => Audit.updateOne(filter, update, options).exec())
		const changed: MoSwapPlan = {
			...plan,
			audit: [
				{
					mo_no: 'TARGET',
					year_month: '2026-01',
					revision: 1,
					defaults: [
						{
							size_numcode: size,
							order_qty: 10,
							beginning_inventory_qty: 0,
							supplemental_stocked_in_qty: 0,
							supplemental_shipped_out_qty: 0
						}
					],
					ledger: []
				}
			]
		}
		await repository.commit(changed, intent)
		expect(write).toHaveBeenCalledTimes(1)
	})

	it('classifies a concurrent match insertion as a concurrency conflict', async () => {
		const { repository, match, outbox } = setup()
		const duplicate = new mongo.MongoServerError({
			message: 'duplicate key',
			code: 11000,
			keyPattern: { epc: 1 }
		})
		match.create.mockRejectedValue(duplicate)
		const changed: MoSwapPlan = {
			...plan,
			match_changes: [{ epc: 'EPC-1', expected_revision: null, set: { mo_no: 'TARGET' } }]
		}

		await expect(repository.commit(changed, intent)).rejects.toBeInstanceOf(MoSwapConcurrencyException)
		expect(outbox.create).not.toHaveBeenCalled()
	})

	it('creates a new monthly audit with ledger defaults and deltas in the same transaction', async () => {
		const { repository, audit, session } = setup()
		const delta = { mo_no: 'TARGET', size_numcode: '8', stocked_in_qty: 1, shipped_out_qty: 1 }
		const changed: MoSwapPlan = {
			...plan,
			audit: [
				{
					mo_no: 'TARGET',
					year_month: '2026-01',
					revision: null,
					defaults: [
						{
							size_numcode: '8',
							order_qty: 10,
							beginning_inventory_qty: 0,
							supplemental_stocked_in_qty: 0,
							supplemental_shipped_out_qty: 0
						}
					],
					ledger: [delta]
				}
			]
		}

		await repository.commit(changed, intent)

		expect(audit.create).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					mo_no: 'TARGET',
					year_month: '2026-01',
					revision: 1,
					size_ledger: {
						'8': {
							order_qty: 10,
							beginning_inventory_qty: 0,
							supplemental_stocked_in_qty: 0,
							supplemental_shipped_out_qty: 0,
							stocked_in_qty: 1,
							shipped_out_qty: 1
						}
					}
				})
			],
			{ session }
		)
	})

	it('treats a concurrent monthly audit insertion as a conflict and does not enqueue', async () => {
		const { repository, audit, outbox } = setup()
		const duplicate = new mongo.MongoServerError({
			message: 'duplicate key',
			code: 11000,
			keyPattern: { year_month: 1, mo_no: 1 }
		})
		audit.create.mockRejectedValue(duplicate)
		const changed: MoSwapPlan = {
			...plan,
			audit: [{ mo_no: 'TARGET', year_month: '2026-01', revision: null, defaults: [], ledger: [] }]
		}

		await expect(repository.commit(changed, intent)).rejects.toBeInstanceOf(MoSwapConcurrencyException)
		expect(outbox.create).not.toHaveBeenCalled()
	})

	it('does not classify a duplicate on an unrelated match index as a concurrency conflict', async () => {
		const { repository, match } = setup()
		const duplicate = new mongo.MongoServerError({
			message: 'duplicate key',
			code: 11000,
			keyPattern: { other: 1 }
		})
		match.create.mockRejectedValue(duplicate)
		const changed: MoSwapPlan = {
			...plan,
			match_changes: [{ epc: 'EPC-1', expected_revision: null, set: { mo_no: 'TARGET' } }]
		}

		await expect(repository.commit(changed, intent)).rejects.toBe(duplicate)
	})

	it('retries planning when concurrent transactions create the outbox counter', async () => {
		const { repository, outbox } = setup()
		const duplicate = new mongo.MongoServerError({
			message: 'duplicate key',
			code: 11000,
			keyPattern: { _id: 1 }
		})
		outbox.findOneAndUpdate.mockReturnValue({
			lean: () => ({ exec: jest.fn().mockRejectedValue(duplicate) })
		})

		await expect(repository.commit(plan, intent)).rejects.toBeInstanceOf(MoSwapConcurrencyException)
		expect(outbox.create).not.toHaveBeenCalled()
	})

	it('preserves an unrelated duplicate key error while allocating the outbox counter', async () => {
		const { repository, outbox } = setup()
		const duplicate = new mongo.MongoServerError({
			message: 'duplicate key',
			code: 11000,
			keyPattern: { other: 1 }
		})
		outbox.findOneAndUpdate.mockReturnValue({
			lean: () => ({ exec: jest.fn().mockRejectedValue(duplicate) })
		})

		await expect(repository.commit(plan, intent)).rejects.toBe(duplicate)
		expect(outbox.create).not.toHaveBeenCalled()
	})

	it('loads selected EPCs, matches, orders and monthly audits from one primary snapshot', async () => {
		jest.useFakeTimers().setSystemTime(new Date('2026-01-15T12:00:00Z'))
		try {
			const { repository, session, txHost, epc, match, order, audit } = setup()
			const candidate = {
				epc: 'EPC-1',
				mo_no: 'SOURCE',
				factory_shoes_style: 'style',
				color_sn: 'color',
				size_numcode: '8',
				status: FinishedGoodsEpcStatus.SCANNING,
				previous_status: FinishedGoodsEpcStatus.IN_STOCK,
				revision: 2
			}
			const matchRecord = { epc: 'EPC-1', mo_no: 'SOURCE', revision: 3 }
			const auditRecord = { mo_no: 'TARGET', year_month: '2026-01', size_ledger: {}, revision: 5 }
			const query = (records: unknown[]) => {
				const result = {
					select: jest.fn().mockReturnThis(),
					read: jest.fn().mockReturnThis(),
					session: jest.fn().mockReturnThis(),
					lean: jest.fn().mockReturnThis(),
					exec: jest.fn().mockResolvedValue(records)
				}
				return result
			}
			const epcQuery = query([candidate])
			const matchQuery = query([matchRecord])
			const orderQuery = query(plan.orders)
			const auditQuery = query([auditRecord])
			Object.assign(epc, { find: jest.fn().mockReturnValue(epcQuery) })
			Object.assign(match, { find: jest.fn().mockReturnValue(matchQuery) })
			Object.assign(order, { find: jest.fn().mockReturnValue(orderQuery) })
			Object.assign(audit, { find: jest.fn().mockReturnValue(auditQuery) })

			const result = await repository.loadExchange({
				deviceSerialNumber: 'device',
				sourceMos: ['SOURCE'],
				targetMo: 'TARGET'
			})

			expect(result).toEqual({
				candidates: [candidate],
				snapshot: {
					epcs: [candidate],
					matches: [matchRecord],
					orders: plan.orders,
					audit: { year_month: '2026-01', records: [auditRecord] }
				}
			})
			for (const item of [epcQuery, matchQuery, orderQuery, auditQuery]) {
				expect(item.read).toHaveBeenCalledWith('primary')
				expect(item.session).toHaveBeenCalledWith(session)
			}
			expect(txHost.withTransaction).toHaveBeenCalledWith(
				Propagation.RequiresNew,
				expect.objectContaining({ readConcern: { level: 'snapshot' }, readPreference: 'primary' }),
				expect.any(Function)
			)
		} finally {
			jest.useRealTimers()
		}
	})

	it('selects upsert EPCs with the requested scan criteria and quantity inside the snapshot', async () => {
		const { repository, epc, match, order, audit, session } = setup()
		const query = {
			select: jest.fn().mockReturnThis(),
			read: jest.fn().mockReturnThis(),
			session: jest.fn().mockReturnThis(),
			limit: jest.fn().mockReturnThis(),
			lean: jest.fn().mockReturnThis(),
			exec: jest.fn().mockResolvedValue([])
		}
		const findEpcs = jest.fn().mockReturnValue(query)
		Object.assign(epc, { find: findEpcs })
		Object.assign(match, { find: jest.fn().mockReturnValue(query) })
		Object.assign(order, { find: jest.fn().mockReturnValue(query) })
		Object.assign(audit, { find: jest.fn().mockReturnValue(query) })

		await repository.loadUpsert({
			deviceSerialNumber: 'device',
			sourceMo: 'SOURCE',
			targetMo: 'TARGET',
			previousStatus: null,
			sizeNumber: '08',
			quantity: 2
		})

		expect(findEpcs).toHaveBeenCalledWith(
			expect.objectContaining({
				mo_no: { $eq: 'SOURCE' },
				size_numcode: { $eq: '08' },
				inbound_device_sn: { $eq: 'device' },
				status: { $eq: FinishedGoodsEpcStatus.SCANNING },
				previous_status: { $eq: null }
			})
		)
		expect(query.limit).toHaveBeenCalledWith(2)
		expect(query.session).toHaveBeenCalledWith(session)
	})
})
