import { randomUUID } from 'node:crypto'

import type { MoSwapPlan } from '../../domain/models/mo-swap-plan'
import type { UpsertEpcsMatchData } from '../../domain/types'
import type { MoSyncIntent } from '../ports/mo-swap-unit-of-work.port'

export function createExchangeMoSyncIntent(plan: MoSwapPlan): MoSyncIntent {
	return {
		operation_id: randomUUID(),
		kind: 'exchange',
		target_mo: plan.target_mo,
		history_sizes: plan.history_sizes.map((item) => ({ ...item })),
		epcs: plan.history_sizes.map(({ epc }) => ({ epc, sync_id: randomUUID() }))
	}
}

export function createUpsertMoSyncIntent(plan: MoSwapPlan, payload: UpsertEpcsMatchData): MoSyncIntent {
	const selected = new Set(plan.history_sizes.map(({ epc }) => epc))
	if (
		selected.size !== plan.history_sizes.length ||
		payload.length !== selected.size ||
		payload.some(({ epc }) => !selected.delete(epc))
	)
		throw new Error('MO sync payload does not match the swap plan')
	return {
		operation_id: randomUUID(),
		kind: 'upsert',
		history_sizes: plan.history_sizes.map((item) => ({ ...item })),
		payload: payload.map((item) => ({ ...item, sync_id: randomUUID() }))
	}
}
