import type { MoSwapPlan } from '../../../domain/models/mo-swap-plan'
import type { UpsertEpcsMatchData } from '../../../domain/types'
import { createExchangeMoSyncIntent, createUpsertMoSyncIntent } from '../mo-sync-intent'

describe('MO sync intents', () => {
	const plan: MoSwapPlan = {
		target_mo: 'B',
		history_sizes: [
			{ epc: 'EPC-1', size_numcode: '09' },
			{ epc: 'EPC-2', size_numcode: '10' }
		],
		epcs: [],
		epc_changes: [],
		match_changes: [],
		orders: [],
		ledger: [],
		audit: []
	}

	it('allocates a distinct marker to each EPC and each exchange operation', () => {
		const first = createExchangeMoSyncIntent(plan)
		const second = createExchangeMoSyncIntent({ ...plan, target_mo: 'A' })
		if (first.kind !== 'exchange' || second.kind !== 'exchange') throw new Error('Expected exchange intent')

		expect(first.operation_id).not.toBe(second.operation_id)
		const markers = [...first.epcs, ...second.epcs].map(({ sync_id }) => sync_id)
		expect(new Set(markers).size).toBe(4)
		expect(markers.every((marker) => /^[0-9a-f-]{36}$/.test(marker))).toBe(true)
		expect(first.history_sizes).toEqual(plan.history_sizes)
	})

	it('creates fresh upsert markers without changing the domain event payload', () => {
		const payload: UpsertEpcsMatchData = [
			{
				epc: 'EPC-1',
				mo_no: 'B',
				sync_id: 'domain-marker',
				mat_code: 'material',
				brand_name: 'brand',
				mo_noseq: '001',
				or_no: 'order',
				or_cust_po: 'purchase-order',
				factory_shoes_style: 'style',
				cust_shoes_style: 'customer',
				color_sn: 'color',
				factory_code_produce: 'factory',
				size_code: 'size',
				size_numcode: '09',
				size_sumqty: 1,
				size_qty: 1,
				remark: 'test'
			}
		]
		const upsertPlan = { ...plan, history_sizes: [plan.history_sizes[0]] }
		const first = createUpsertMoSyncIntent(upsertPlan, payload)
		const second = createUpsertMoSyncIntent(upsertPlan, payload)
		if (first.kind !== 'upsert' || second.kind !== 'upsert') throw new Error('Expected upsert intent')

		expect(payload[0].sync_id).toBe('domain-marker')
		expect(first.payload[0].sync_id).not.toBe(payload[0].sync_id)
		expect(first.payload[0].sync_id).not.toBe(second.payload[0].sync_id)
		expect(first.history_sizes).toEqual(upsertPlan.history_sizes)
		expect(() => createUpsertMoSyncIntent(plan, payload)).toThrow('MO sync payload does not match the swap plan')
	})
})
