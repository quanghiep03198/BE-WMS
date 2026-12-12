import type { TManufacturingOrder } from '@modules/order/types'
import { FinishedGoodsEpcStatus } from '../../constants'
import { UpsertedEpcsMatchEvent } from '../../events/upserted-epcs-match/upserted-epcs-match.event'
import { ExcessInboundOrderException } from '../../exceptions/excess-order.exception'
import { MismatchingMoSpecsException, MismatchingSizeNumberException } from '../../exceptions/mo-exchange-tx.exception'
import { UpsertEpcsMatchTransaction, type UpsertEpcInformationPayload } from '../upsert-epcs-match-transaction.model'

describe('UpsertEpcsMatchTransaction batch validation', () => {
	const target: TManufacturingOrder = {
		mo_no: 'TARGET',
		brand_name: 'brand',
		mat_code: 'material',
		mo_noseq: '001',
		or_no: 'order',
		or_cust_po: 'purchase-order',
		factory_shoes_style: 'style',
		cust_shoes_style: 'customer-style',
		color_sn: 'color',
		size_numcode: '08',
		size_code: 'size-code',
		size_sumqty: 10,
		factory_code_produce: 'factory',
		sizes: [{ size_numcode: '08', size_qty: 10 }]
	}

	const valid = {
		epc: 'VALID',
		mo_no: 'SOURCE',
		factory_shoes_style: 'style',
		color_sn: 'color',
		size_numcode: '08'
	}

	it('BR-05: plans the ledger transfer when an in-stock EPC changes MO and size', () => {
		const transaction = new UpsertEpcsMatchTransaction(
			[valid],
			{
				...target,
				sizes: [
					{ size_numcode: '08', size_qty: 10 },
					{ size_numcode: '09', size_qty: 10 }
				]
			},
			'09'
		)

		const plan = transaction.swap(
			{
				audit: { year_month: '2026-01', records: [] },
				matches: [{ epc: 'VALID', mo_no: 'EARLIER', revision: 5 }],
				epcs: [
					{
						epc: 'VALID',
						mo_no: 'SOURCE',
						size_numcode: '08',
						status: FinishedGoodsEpcStatus.SCANNING,
						previous_status: FinishedGoodsEpcStatus.IN_STOCK
					}
				],
				orders: [
					{
						mo_no: 'SOURCE',
						size_ledger: { '08': { order_qty: 10, stocked_in_qty: 3, total_recall_tx: 0, total_return_tx: 0 } }
					},
					{
						mo_no: 'TARGET',
						size_ledger: { '9': { order_qty: 10, stocked_in_qty: 5, total_recall_tx: 0, total_return_tx: 0 } }
					}
				]
			},
			new Date('2026-01-02T03:04:05Z')
		)

		expect(plan.ledger).toEqual([
			{ mo_no: 'SOURCE', size_numcode: '08', stocked_in_qty: -1, shipped_out_qty: 0 },
			{ mo_no: 'TARGET', size_numcode: '9', stocked_in_qty: 1, shipped_out_qty: 0 }
		])
		expect(plan.match_changes).toEqual([
			{
				epc: 'VALID',
				expected_revision: 5,
				set: {
					old_mo_no: 'EARLIER',
					mo_no: 'TARGET',
					factory_code_produce: 'factory',
					cust_shoes_style: 'customer-style',
					factory_shoes_style: 'style',
					color_sn: 'color',
					size_numcode: '09'
				}
			}
		])
		expect(plan.epc_changes).toEqual([
			{
				epc: 'VALID',
				expected_revision: 0,
				set: {
					mo_no: 'TARGET',
					factory_code_produce: 'factory',
					cust_shoes_style: 'customer-style',
					factory_shoes_style: 'style',
					color_sn: 'color',
					size_numcode: '09'
				}
			}
		])
		expect(transaction.getUncommittedEvents()).toEqual([new UpsertedEpcsMatchEvent(plan.match_payload)])
	})

	it('BR-05: rejects an upsert exceeding the persisted target limit without emitting an event', () => {
		const transaction = new UpsertEpcsMatchTransaction([valid], target, '08')

		expect(() =>
			transaction.swap({
				audit: { year_month: '2026-01', records: [] },
				matches: [],
				epcs: [
					{
						epc: 'VALID',
						mo_no: 'SOURCE',
						size_numcode: '08',
						status: FinishedGoodsEpcStatus.SCANNING,
						previous_status: FinishedGoodsEpcStatus.IN_STOCK
					}
				],
				orders: [
					{
						mo_no: 'SOURCE',
						size_ledger: { '08': { order_qty: 10, stocked_in_qty: 3, total_recall_tx: 0, total_return_tx: 0 } }
					},
					{
						mo_no: 'TARGET',
						size_ledger: { '08': { order_qty: 10, stocked_in_qty: 10, total_recall_tx: 0, total_return_tx: 0 } }
					}
				]
			})
		).toThrow(ExcessInboundOrderException)
		expect(transaction.getUncommittedEvents()).toHaveLength(0)
	})

	describe.each(['first', 'last'] as const)('mismatched EPC in the %s position', (position) => {
		it.each([
			['factory_shoes_style', 'other-style', MismatchingMoSpecsException],
			['color_sn', 'other-color', MismatchingMoSpecsException],
			['size_numcode', '09', MismatchingSizeNumberException]
		] as const)('rejects a mismatched %s', (field, value, exception) => {
			const invalid = { ...valid, epc: 'INVALID', [field]: value }
			const epcs: UpsertEpcInformationPayload = position === 'first' ? [invalid, valid] : [valid, invalid]
			const transaction = new UpsertEpcsMatchTransaction(epcs, target, '08')

			expect(() => transaction.upsertMatch()).toThrow(exception)
			expect(transaction.getUncommittedEvents()).toHaveLength(0)
		})
	})

	it('allows unknown EPC information to be filled from the target MO', () => {
		const transaction = new UpsertEpcsMatchTransaction(
			[
				{
					epc: 'UNKNOWN',
					mo_no: 'Unknown',
					factory_shoes_style: 'Unknown',
					color_sn: 'Unknown',
					size_numcode: 'Unknown'
				}
			],
			target,
			'08'
		)

		expect(transaction.upsertMatch().getPayload()).toEqual([
			expect.objectContaining({
				epc: 'UNKNOWN',
				mo_no: 'TARGET',
				factory_shoes_style: 'style',
				color_sn: 'color',
				size_numcode: '08'
			})
		])
	})

	it('BR-03: emits the validated match payload for every EPC', () => {
		const transaction = new UpsertEpcsMatchTransaction([valid, { ...valid, epc: 'SECOND' }], target, '08')

		const payload = transaction.upsertMatch(new Date('2026-01-02T03:04:05Z')).getPayload()

		expect(payload.map(({ epc, mo_no, size_numcode }) => ({ epc, mo_no, size_numcode }))).toEqual([
			{ epc: 'VALID', mo_no: 'TARGET', size_numcode: '08' },
			{ epc: 'SECOND', mo_no: 'TARGET', size_numcode: '08' }
		])
		expect(transaction.getUncommittedEvents()).toEqual([new UpsertedEpcsMatchEvent(payload)])
	})
})
