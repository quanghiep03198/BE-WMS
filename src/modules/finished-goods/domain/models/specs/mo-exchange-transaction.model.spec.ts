import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { ExchangedManufacturingOrderEvent } from '../../events/exchanged-manufacturing-order/exchanged-manufacturing-order.event'
import { ExcessInboundOrderException } from '../../exceptions/excess-order.exception'
import { MismatchingMoSpecsException, MismatchingSizeNumberException } from '../../exceptions/mo-exchange-tx.exception'
import { SizeNumber } from '../../value-objects/size-number.vo'
import { MoExchangeTransaction } from '../mo-exchange-transaction.model'

describe('MoExchangeTransaction inbound limit', () => {
	const target = {
		mo_no: 'TARGET',
		factory_shoes_style: 'style',
		color_sn: 'color',
		sizes: [new SizeNumber('8'), new SizeNumber('9')]
	}

	it('BR-03: validates product attributes from the selected snapshot before planning an exchange', () => {
		const candidate = {
			epc: 'E1',
			mo_no: 'SOURCE',
			factory_shoes_style: 'other-style',
			color_sn: 'color',
			size_numcode: '8',
			status: FinishedGoodsEpcStatus.SCANNING
		}
		const transaction = MoExchangeTransaction.fromSnapshot([candidate], target)

		expect(() =>
			transaction.swap({
				epcs: [candidate],
				matches: [],
				orders: [
					{
						mo_no: 'TARGET',
						size_ledger: { '8': { order_qty: 10, stocked_in_qty: 0, total_recall_tx: 0, total_return_tx: 0 } }
					}
				],
				audit: { year_month: '2026-01', records: [] }
			})
		).toThrow(MismatchingMoSpecsException)
		expect(transaction.getUncommittedEvents()).toHaveLength(0)
	})

	it('BR-05: plans inbound and outbound ledger transfers for a shipped EPC using each MO ledger size', () => {
		const transaction = new MoExchangeTransaction(
			[source('SOURCE', ['E1'], [], [{ size_numcode: new SizeNumber('08'), qty: 1 }])],
			target,
			[progress('8', 10, 5, 3), progress('9', 10, 0, 0)]
		)

		const plan = transaction.swap({
			epcs: [
				{
					epc: 'E1',
					mo_no: 'SOURCE',
					size_numcode: '08',
					status: FinishedGoodsEpcStatus.SCANNING,
					previous_status: FinishedGoodsEpcStatus.SHIPPED,
					revision: 2
				}
			],
			orders: [
				{
					mo_no: 'SOURCE',
					revision: 4,
					size_ledger: {
						'08': { order_qty: 10, stocked_in_qty: 3, total_recall_tx: 0, total_return_tx: 0 },
						'09': { order_qty: 4, stocked_in_qty: 0, total_recall_tx: 0, total_return_tx: 0 }
					}
				},
				{
					mo_no: 'TARGET',
					revision: 6,
					size_ledger: { '8': { order_qty: 10, stocked_in_qty: 8, total_recall_tx: 0, total_return_tx: 0 } }
				}
			],
			audit: {
				year_month: '2026-01',
				records: [{ mo_no: 'SOURCE', revision: 3, size_ledger: { '08': {} } }]
			},
			matches: [{ epc: 'E1', mo_no: 'SOURCE', revision: 7 }]
		})

		expect(plan.ledger).toEqual([
			{ mo_no: 'SOURCE', size_numcode: '08', stocked_in_qty: -1, shipped_out_qty: -1 },
			{ mo_no: 'TARGET', size_numcode: '8', stocked_in_qty: 1, shipped_out_qty: 1 }
		])
		expect(plan.history_sizes).toEqual([{ epc: 'E1', size_numcode: '8' }])
		expect(plan.match_changes).toEqual([
			{ epc: 'E1', expected_revision: 7, set: { old_mo_no: 'SOURCE', mo_no: 'TARGET' } }
		])
		expect(plan.epc_changes).toEqual([{ epc: 'E1', expected_revision: 2, set: { mo_no: 'TARGET' } }])
		expect(plan.audit).toEqual([
			{
				mo_no: 'SOURCE',
				year_month: '2026-01',
				revision: 3,
				defaults: [
					{
						size_numcode: '09',
						order_qty: 4,
						beginning_inventory_qty: 0,
						stocked_in_qty: 0,
						shipped_out_qty: 0,
						supplemental_stocked_in_qty: 0,
						supplemental_shipped_out_qty: 0
					}
				],
				ledger: [plan.ledger[0]]
			},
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
				ledger: [plan.ledger[1]]
			}
		])
		expect(transaction.getUncommittedEvents()).toEqual([new ExchangedManufacturingOrderEvent(['E1'], 'TARGET')])
	})

	it('BR-05: rejects an exchange from a stale capacity snapshot without emitting an event', () => {
		const transaction = new MoExchangeTransaction(
			[source('SOURCE', ['E1'], [{ size_numcode: new SizeNumber('8'), qty: 1 }])],
			target,
			[progress('8', 10, 5, 3), progress('9', 10, 0, 0)]
		)

		expect(() =>
			transaction.swap({
				audit: { year_month: '2026-01', records: [] },
				matches: [],
				epcs: [
					{
						epc: 'E1',
						mo_no: 'SOURCE',
						size_numcode: '8',
						status: FinishedGoodsEpcStatus.SCANNING,
						previous_status: FinishedGoodsEpcStatus.IN_STOCK,
						revision: 1
					}
				],
				orders: [
					{
						mo_no: 'SOURCE',
						revision: 1,
						size_ledger: { '8': { order_qty: 10, stocked_in_qty: 2, total_recall_tx: 0, total_return_tx: 0 } }
					},
					{
						mo_no: 'TARGET',
						revision: 2,
						size_ledger: { '8': { order_qty: 10, stocked_in_qty: 10, total_recall_tx: 0, total_return_tx: 0 } }
					}
				]
			})
		).toThrow(ExcessInboundOrderException)
		expect(transaction.getUncommittedEvents()).toHaveLength(0)
	})

	it('BR-03: rejects an unstocked EPC when its target size is absent from the snapshot ledger', () => {
		const transaction = new MoExchangeTransaction([source('SOURCE', ['E1'], [])], target, [
			progress('8', 10, 0, 0),
			progress('9', 10, 0, 0)
		])

		expect(() =>
			transaction.swap({
				audit: { year_month: '2026-01', records: [] },
				matches: [],
				epcs: [{ epc: 'E1', mo_no: 'SOURCE', size_numcode: '8', status: FinishedGoodsEpcStatus.SCANNING }],
				orders: [
					{
						mo_no: 'TARGET',
						size_ledger: { '9': { order_qty: 10, stocked_in_qty: 0, total_recall_tx: 0, total_return_tx: 0 } }
					}
				]
			})
		).toThrow(MismatchingSizeNumberException)
		expect(transaction.getUncommittedEvents()).toHaveLength(0)
	})

	it('BR-05: does not adjust ledger counts for an EPC staying in its MO or not yet stocked', () => {
		const transaction = new MoExchangeTransaction(
			[source('TARGET', ['E1'], [{ size_numcode: new SizeNumber('8'), qty: 1 }]), source('SOURCE', ['E2'], [])],
			target,
			[progress('8', 10, 2, 0), progress('9', 10, 0, 0)]
		)

		const plan = transaction.swap({
			audit: { year_month: '2026-01', records: [] },
			matches: [],
			epcs: [
				{
					epc: 'E1',
					mo_no: 'TARGET',
					size_numcode: '8',
					status: FinishedGoodsEpcStatus.SCANNING,
					previous_status: FinishedGoodsEpcStatus.IN_STOCK
				},
				{ epc: 'E2', mo_no: 'SOURCE', size_numcode: '8', status: FinishedGoodsEpcStatus.SCANNING }
			],
			orders: [
				{
					mo_no: 'TARGET',
					size_ledger: { '8': { order_qty: 10, stocked_in_qty: 2, total_recall_tx: 0, total_return_tx: 0 } }
				}
			]
		})

		expect(plan.ledger).toEqual([])
		expect(plan.epcs.map((epc) => epc.epc)).toEqual(['E1', 'E2'])
	})

	it('BR-05: rejects a snapshot that duplicates one selected EPC and omits another', () => {
		const transaction = new MoExchangeTransaction([source('SOURCE', ['E1', 'E2'], [])], target, [])
		const epc = { epc: 'E1', mo_no: 'SOURCE', size_numcode: '8', status: FinishedGoodsEpcStatus.SCANNING }

		expect(() =>
			transaction.swap({
				audit: { year_month: '2026-01', records: [] },
				matches: [],
				epcs: [epc, epc],
				orders: [
					{
						mo_no: 'TARGET',
						size_ledger: { '8': { order_qty: 10, stocked_in_qty: 0, total_recall_tx: 0, total_return_tx: 0 } }
					}
				]
			})
		).toThrow('Exchange snapshot does not match the selected EPCs')
		expect(transaction.getUncommittedEvents()).toHaveLength(0)
	})

	it('allows effective inbound to reach the order limit', () => {
		const transaction = new MoExchangeTransaction(
			[source('SOURCE', ['E1', 'E2'], [{ size_numcode: new SizeNumber('08'), qty: 2 }])],
			target,
			[progress('8', 10, 5, 3), progress('9', 10, 0, 0)]
		)
		expect(transaction.exchange()).toEqual(['E1', 'E2'])
	})

	it('BR-05: emits the selected EPCs and target MO after a valid exchange', () => {
		const transaction = new MoExchangeTransaction(
			[source('SOURCE', ['E1'], [{ size_numcode: new SizeNumber('8'), qty: 1 }])],
			target,
			[progress('8', 10, 5, 3), progress('9', 10, 0, 0)]
		)

		transaction.exchange()

		expect(transaction.getUncommittedEvents()).toEqual([new ExchangedManufacturingOrderEvent(['E1'], 'TARGET')])
	})

	it('rejects the sum from multiple source MOs for a size over the limit without applying an event', () => {
		const transaction = new MoExchangeTransaction(
			[
				source('SOURCE1', ['E1'], [{ size_numcode: new SizeNumber('8'), qty: 1 }]),
				source('SOURCE2', ['E2'], [{ size_numcode: new SizeNumber('8'), qty: 1 }])
			],
			target,
			[progress('8', 10, 6, 3), progress('9', 10, 0, 0)]
		)
		expect(() => transaction.exchange()).toThrow(ExcessInboundOrderException)
		expect(transaction.getUncommittedEvents()).toHaveLength(0)
	})

	it('BR-05: rejects shipped transfers that exceed the target size limit', () => {
		const transaction = new MoExchangeTransaction(
			[
				source('SOURCE1', ['E1'], [], [{ size_numcode: new SizeNumber('8'), qty: 1 }]),
				source('SOURCE2', ['E2'], [], [{ size_numcode: new SizeNumber('8'), qty: 1 }]),
				source('SOURCE3', ['E3'], [], [{ size_numcode: new SizeNumber('8'), qty: 1 }])
			],
			target,
			[progress('8', 10, 5, 3), progress('9', 10, 0, 0)]
		)

		expect(() => transaction.exchange()).toThrow(ExcessInboundOrderException)
		expect(transaction.getUncommittedEvents()).toHaveLength(0)
	})

	it('BR-05: allows shipped transfers to reach the target size limit', () => {
		const transaction = new MoExchangeTransaction(
			[source('SOURCE', ['E1', 'E2'], [], [{ size_numcode: new SizeNumber('8'), qty: 2 }])],
			target,
			[progress('8', 10, 5, 3), progress('9', 10, 0, 0)]
		)

		expect(transaction.exchange()).toEqual(['E1', 'E2'])
	})

	it('checks each affected size without counting EPCs that do not change the ledger', () => {
		const transaction = new MoExchangeTransaction(
			[source('SOURCE', ['E1', 'E2', 'E3'], [{ size_numcode: new SizeNumber('9'), qty: 1 }])],
			target,
			[progress('8', 2, 2, 0), progress('9', 4, 2, 1)]
		)
		expect(transaction.exchange()).toEqual(['E1', 'E2', 'E3'])
	})

	it('BR-03: rejects an affected size missing from the target ledger', () => {
		const transaction = new MoExchangeTransaction(
			[source('SOURCE', ['E1'], [{ size_numcode: new SizeNumber('8'), qty: 1 }])],
			target,
			[]
		)
		expect(() => transaction.exchange()).toThrow(MismatchingSizeNumberException)
	})

	it('BR-03: rejects an unstocked EPC whose size is missing from the target ledger', () => {
		const transaction = new MoExchangeTransaction([source('SOURCE', ['E1'], [])], target, [progress('9', 10, 0, 0)])

		expect(() => transaction.exchange()).toThrow(MismatchingSizeNumberException)
		expect(transaction.getUncommittedEvents()).toHaveLength(0)
	})

	it('BR-03: rejects an unstocked batch when the target MO ledger is missing', () => {
		const transaction = new MoExchangeTransaction([source('SOURCE', ['E1'], [])], target, [])

		expect(() => transaction.exchange()).toThrow(MismatchingSizeNumberException)
		expect(transaction.getUncommittedEvents()).toHaveLength(0)
	})

	it('BR-03: accepts unstocked EPCs when every size exists in the target ledger', () => {
		const transaction = new MoExchangeTransaction([source('SOURCE', ['E1', 'E2'], [])], target, [
			progress('08', 10, 0, 0),
			progress('09', 10, 0, 0)
		])

		expect(transaction.exchange()).toEqual(['E1', 'E2'])
	})

	function source(
		mo_no: string,
		epcs: string[],
		stocked_in_sizes: Array<{ size_numcode: SizeNumber; qty: number }>,
		shipped_out_sizes: Array<{ size_numcode: SizeNumber; qty: number }> = []
	) {
		return {
			mo_no,
			epcs,
			factory_shoes_style: 'style',
			color_sn: 'color',
			sizes: target.sizes,
			stocked_in_sizes,
			shipped_out_sizes
		}
	}

	function progress(size: string, order_qty: number, instock_qty: number, shipped_out_qty: number) {
		return { size_numcode: new SizeNumber(size), order_qty, instock_qty, shipped_out_qty }
	}
})
