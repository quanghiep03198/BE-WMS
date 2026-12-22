import { MoSyncCdcRecovery } from '@modules/finished-goods/application/services/mo-sync-cdc-recovery'
import { FinishedGoodsEpcMatchCdcHandler } from '../epc-match.cdc'

describe('FinishedGoodsEpcMatchCdcHandler', () => {
	const row = {
		EPC_Code: 'EPC-1',
		mo_no: 'MO-ORIGINAL',
		mo_no_actual: 'MO-1',
		mo_noseq: '001',
		shoestyle_codefactory: 'style',
		cust_shoestyle: 'style',
		color_sn: 'color',
		factory_code_produce: 'factory',
		size_qty: 1,
		size_numcode: '08/09'
	}
	type CdcRow = Omit<typeof row, 'mo_no_actual'> & { mo_no_actual: string | null }

	function setup(
		updateHistory = jest.fn().mockResolvedValue(undefined),
		orders: Array<{ mo_no: string; size_ledger: Map<string, object> | Record<string, object> }> = [
			{ mo_no: 'MO-1', size_ledger: new Map([['09', {}]]) },
			{ mo_no: 'MO-ORIGINAL', size_ledger: new Map([['09', {}]]) }
		],
		snapshotCurrent = true,
		pendingIntent = false
	) {
		const receiptsById = new Map<string, { status: 'mongo_applied' | 'complete'; result: unknown }>()
		const receipts = {
			applyMongoOnce: jest.fn(async (eventId: string, _sequence: string, apply: () => Promise<unknown>) => {
				const prior = receiptsById.get(eventId)
				if (prior) return prior
				const result = await apply()
				const receipt = { status: 'mongo_applied' as const, result }
				receiptsById.set(eventId, receipt)
				return receipt
			}),
			markComplete: jest.fn(async (eventId: string) => {
				const receipt = receiptsById.get(eventId)
				if (receipt) receipt.status = 'complete'
			})
		}
		const recovery = new MoSyncCdcRecovery(receipts as never)
		const getManyManufacturingOrders = jest.fn().mockResolvedValue(orders)
		const upsertEpcsMatch = jest.fn().mockResolvedValue(undefined)
		const insertEpcsMatchIfMissing = jest.fn().mockResolvedValue(undefined)
		const isCdcSnapshotCurrent = jest.fn().mockResolvedValue(snapshotCurrent)
		const hasPendingIntent = jest.fn().mockResolvedValue(pendingIntent)
		const handler = new FinishedGoodsEpcMatchCdcHandler(
			{ getManyManufacturingOrders } as never,
			{ upsertEpcsMatch, insertEpcsMatchIfMissing } as never,
			{ updateCdcMoHistory: updateHistory, isCdcSnapshotCurrent } as never,
			recovery,
			{ hasPendingIntent } as never
		)
		return {
			handler,
			receipts,
			getManyManufacturingOrders,
			upsertEpcsMatch,
			insertEpcsMatchIfMissing,
			updateHistory,
			isCdcSnapshotCurrent,
			hasPendingIntent
		}
	}

	function context(operation: 'insert' | 'update' | 'delete', record: CdcRow = row, sequence = '02') {
		return {
			table: 'dv_rfidmatchmst_cust',
			changes: [{ operation, lsn: '01', sequence, data: [record] }]
		}
	}

	it('uses the original MO for an empty actual MO and persists the resolved history input', async () => {
		const { handler, getManyManufacturingOrders, insertEpcsMatchIfMissing, updateHistory } = setup()

		await handler.handle(context('update', { ...row, mo_no_actual: '' }))

		expect(getManyManufacturingOrders).toHaveBeenCalledWith(['MO-ORIGINAL'])
		expect(insertEpcsMatchIfMissing).not.toHaveBeenCalled()
		expect(updateHistory).toHaveBeenCalledWith([
			{
				epc: 'EPC-1',
				mo_no: 'MO-ORIGINAL',
				size_numcode: '09',
				source_mo_no: 'MO-ORIGINAL',
				source_mo_no_actual: '',
				source_size_numcode: '08/09'
			}
		])
	})

	it('falls back to the original MO when the actual MO is null', async () => {
		const { handler, getManyManufacturingOrders, updateHistory } = setup()

		await handler.handle(context('update', { ...row, mo_no_actual: null }))

		expect(getManyManufacturingOrders).toHaveBeenCalledWith(['MO-ORIGINAL'])
		expect(updateHistory).toHaveBeenCalledWith([
			expect.objectContaining({ mo_no: 'MO-ORIGINAL', source_mo_no_actual: '' })
		])
	})

	it('replays a failed SQL history update without repeating the Mongo reconcile', async () => {
		const failure = new Error('test SQL failure')
		const updateHistory = jest.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined)
		const { handler, receipts, getManyManufacturingOrders, upsertEpcsMatch } = setup(updateHistory)

		await expect(handler.handle(context('update'))).rejects.toBe(failure)
		await handler.handle(context('update'))

		expect(receipts.applyMongoOnce).toHaveBeenCalledTimes(2)
		expect(receipts.applyMongoOnce.mock.calls[0][0]).toBe(receipts.applyMongoOnce.mock.calls[1][0])
		expect(getManyManufacturingOrders).toHaveBeenCalledTimes(1)
		expect(upsertEpcsMatch).toHaveBeenCalledTimes(1)
		expect(updateHistory).toHaveBeenCalledTimes(2)
		expect(receipts.markComplete).toHaveBeenCalledTimes(1)
	})

	it('discards an update whose captured SQL state is no longer current', async () => {
		const { handler, receipts, getManyManufacturingOrders, upsertEpcsMatch, updateHistory, isCdcSnapshotCurrent } =
			setup(undefined, undefined, false)

		await handler.handle(context('update'))

		expect(isCdcSnapshotCurrent).toHaveBeenCalledWith([
			{
				epc: 'EPC-1',
				source_mo_no: 'MO-ORIGINAL',
				source_mo_no_actual: 'MO-1',
				source_size_numcode: '08/09'
			}
		])
		expect(receipts.markComplete).toHaveBeenCalledTimes(1)
		expect(getManyManufacturingOrders).not.toHaveBeenCalled()
		expect(upsertEpcsMatch).not.toHaveBeenCalled()
		expect(updateHistory).not.toHaveBeenCalled()
	})

	it('defers CDC while an MO sync intent is pending', async () => {
		const { handler, receipts, getManyManufacturingOrders, upsertEpcsMatch } = setup(undefined, undefined, true, true)

		await expect(handler.handle(context('update'))).rejects.toThrow('MO sync outbox has pending intents')

		expect(receipts.applyMongoOnce).not.toHaveBeenCalled()
		expect(getManyManufacturingOrders).not.toHaveBeenCalled()
		expect(upsertEpcsMatch).not.toHaveBeenCalled()
	})

	it('keeps CDC insert insert-only and does not update the SQL history tables', async () => {
		const { handler, insertEpcsMatchIfMissing, upsertEpcsMatch, updateHistory } = setup()

		await handler.handle(context('insert'))

		expect(insertEpcsMatchIfMissing).toHaveBeenCalledWith([
			expect.objectContaining({ epc: 'EPC-1', mo_no: 'MO-1', size_numcode: '09' })
		])
		expect(upsertEpcsMatch).not.toHaveBeenCalled()
		expect(updateHistory).not.toHaveBeenCalled()
	})

	it('matches decimal sizes from an object ledger', async () => {
		const { handler, upsertEpcsMatch } = setup(undefined, [{ mo_no: 'MO-1', size_ledger: { '05.5': {} } }])
		await handler.handle(context('update', { ...row, size_numcode: '05.5' }))
		expect(upsertEpcsMatch).toHaveBeenCalledWith([expect.objectContaining({ mo_no: 'MO-1', size_numcode: '05.5' })])
	})

	it('does not write Mongo or SQL for a CDC delete', async () => {
		const {
			handler,
			receipts,
			getManyManufacturingOrders,
			insertEpcsMatchIfMissing,
			upsertEpcsMatch,
			updateHistory
		} = setup()

		await handler.handle(context('delete'))

		expect(receipts.applyMongoOnce).not.toHaveBeenCalled()
		expect(getManyManufacturingOrders).not.toHaveBeenCalled()
		expect(insertEpcsMatchIfMissing).not.toHaveBeenCalled()
		expect(upsertEpcsMatch).not.toHaveBeenCalled()
		expect(updateHistory).not.toHaveBeenCalled()
	})

	it('rejects a replayable event without its sequence before writing either database', async () => {
		const { handler, receipts, upsertEpcsMatch } = setup()

		await expect(handler.handle(context('update', row, ''))).rejects.toThrow('CDC event identity is missing')

		expect(receipts.applyMongoOnce).not.toHaveBeenCalled()
		expect(upsertEpcsMatch).not.toHaveBeenCalled()
	})

	it.each([
		{ orders: [], size: '08/09', message: 'CDC manufacturing order or size ledger not found' },
		{
			orders: [{ mo_no: 'MO-1', size_ledger: new Map([['10', {}]]) }],
			size: '08/09',
			message: 'CDC size does not match the manufacturing order ledger'
		},
		{
			orders: [{ mo_no: 'MO-1', size_ledger: new Map([['10', {}]]) }],
			size: '',
			message: 'CDC size does not match the manufacturing order ledger'
		}
	])('rejects invalid CDC order or size before Mongo writes', async ({ orders, size, message }) => {
		const { handler, upsertEpcsMatch, updateHistory } = setup(undefined, orders)

		await expect(handler.handle(context('update', { ...row, size_numcode: size }))).rejects.toThrow(message)
		expect(upsertEpcsMatch).not.toHaveBeenCalled()
		expect(updateHistory).not.toHaveBeenCalled()
	})
})
