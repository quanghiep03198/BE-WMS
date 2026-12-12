import { FinishedGoodsEpcStatus } from '../constants'
import { ExcessInboundOrderException } from '../exceptions/excess-order.exception'
import { MismatchingSizeNumberException } from '../exceptions/mo-exchange-tx.exception'
import { SizeNumber } from '../value-objects/size-number.vo'

export type MoSwapEpcSnapshot = {
	epc: string
	mo_no: string
	size_numcode: string
	status: FinishedGoodsEpcStatus
	previous_status?: FinishedGoodsEpcStatus | null
	revision?: number
}

export type MoSwapCandidate = MoSwapEpcSnapshot & { factory_shoes_style: string; color_sn: string }

export type MoSwapOrderSnapshot = {
	mo_no: string
	revision?: number
	size_ledger: Record<
		string,
		{ order_qty: number; stocked_in_qty: number; total_recall_tx: number; total_return_tx: number }
	>
}

export type MoSwapSnapshot = {
	epcs: MoSwapEpcSnapshot[]
	orders: MoSwapOrderSnapshot[]
	matches: Array<{ epc: string; mo_no: string; revision?: number }>
	audit: {
		year_month: string
		records: Array<{ mo_no: string; revision?: number; size_ledger: Record<string, unknown> }>
	}
}

export type MoSwapLedgerChange = {
	mo_no: string
	size_numcode: string
	stocked_in_qty: number
	shipped_out_qty: number
}

type MoSwapEpcFields = {
	mo_no: string
	factory_code_produce?: string
	cust_shoes_style?: string
	factory_shoes_style?: string
	color_sn?: string
	size_numcode?: string
}

export type MoSwapPlan = {
	epcs: MoSwapEpcSnapshot[]
	epc_changes: Array<{ epc: string; expected_revision: number; set: MoSwapEpcFields }>
	orders: MoSwapOrderSnapshot[]
	ledger: MoSwapLedgerChange[]
	target_mo: string
	history_sizes: Array<{ epc: string; size_numcode: string }>
	match_changes: Array<{
		epc: string
		expected_revision: number | null
		set: (MoSwapEpcFields & { old_mo_no?: string }) | null
	}>
	audit: Array<{
		mo_no: string
		year_month: string
		revision: number | null
		defaults: Array<{
			size_numcode: string
			order_qty: number
			beginning_inventory_qty: number
			stocked_in_qty?: number
			shipped_out_qty?: number
			supplemental_stocked_in_qty: number
			supplemental_shipped_out_qty: number
		}>
		ledger: MoSwapLedgerChange[]
	}>
}

function findSize(order: MoSwapOrderSnapshot | undefined, size: string): string {
	if (!order?.size_ledger) throw new MismatchingSizeNumberException()
	if (Object.hasOwn(order.size_ledger, size)) return size
	const key = Object.keys(order.size_ledger).find((candidate) =>
		new SizeNumber(candidate).isEqual(new SizeNumber(size))
	)
	if (key === undefined) throw new MismatchingSizeNumberException()
	return key
}

export function planMoExchange(snapshot: MoSwapSnapshot, selectedEpcs: string[], targetMo: string): MoSwapPlan {
	return planMoTransfer(snapshot, selectedEpcs, targetMo, undefined, true)
}

export function planMoUpsert(
	snapshot: MoSwapSnapshot,
	selectedEpcs: string[],
	targetMo: string,
	targetSize: string
): MoSwapPlan {
	return planMoTransfer(snapshot, selectedEpcs, targetMo, targetSize, false)
}

function planMoTransfer(
	snapshot: MoSwapSnapshot,
	selectedEpcs: string[],
	targetMo: string,
	targetSize: string | undefined,
	transferShipped: boolean
): MoSwapPlan {
	const selected = new Set(selectedEpcs)
	const epcs = snapshot.epcs.filter((epc) => selected.has(epc.epc))
	if (
		epcs.length !== selected.size ||
		new Set(epcs.map(({ epc }) => epc)).size !== selected.size ||
		selected.size !== selectedEpcs.length
	)
		throw new Error('Exchange snapshot does not match the selected EPCs')

	const orders = new Map(snapshot.orders.map((order) => [order.mo_no, order]))
	const target = orders.get(targetMo)
	const history_sizes = epcs.map(({ epc, size_numcode }) => ({
		epc,
		size_numcode: findSize(target, targetSize ?? size_numcode)
	}))
	const destinationSizes = new Map(history_sizes.map(({ epc, size_numcode }) => [epc, size_numcode]))
	const changes = new Map<string, Map<string, MoSwapLedgerChange>>()

	const add = (mo: string, size: string, inbound: number, shipped: number) => {
		const sizes = changes.get(mo) ?? new Map<string, MoSwapLedgerChange>()
		const change = sizes.get(size) ?? { mo_no: mo, size_numcode: size, stocked_in_qty: 0, shipped_out_qty: 0 }
		change.stocked_in_qty += inbound
		change.shipped_out_qty += shipped
		sizes.set(size, change)
		changes.set(mo, sizes)
	}

	for (const epc of epcs) {
		const destinationSize = destinationSizes.get(epc.epc)
		if (
			epc.status !== FinishedGoodsEpcStatus.SCANNING ||
			(epc.previous_status !== FinishedGoodsEpcStatus.IN_STOCK &&
				(!transferShipped || epc.previous_status !== FinishedGoodsEpcStatus.SHIPPED))
		)
			continue

		const sourceSize = findSize(orders.get(epc.mo_no), epc.size_numcode)
		if (epc.mo_no === targetMo && sourceSize === destinationSize) continue
		const shipped = epc.previous_status === FinishedGoodsEpcStatus.SHIPPED ? 1 : 0
		add(epc.mo_no, sourceSize, -1, -shipped)
		add(targetMo, destinationSize, 1, shipped)
	}

	const ledger = [...changes.values()]
		.flatMap((sizes) => [...sizes.values()])
		.filter((change) => change.stocked_in_qty !== 0 || change.shipped_out_qty !== 0)
	for (const change of ledger) {
		if (change.mo_no !== targetMo || change.stocked_in_qty <= 0) continue
		const size = target.size_ledger[change.size_numcode]
		const inbound = (size.stocked_in_qty ?? 0) + (size.total_return_tx ?? 0) - (size.total_recall_tx ?? 0)
		if (
			!Number.isFinite(size.order_qty) ||
			!Number.isFinite(inbound) ||
			inbound + change.stocked_in_qty > size.order_qty
		)
			throw new ExcessInboundOrderException()
	}

	const audit: MoSwapPlan['audit'] = []
	for (const mo of changes.keys()) {
		const deltas = ledger.filter((change) => change.mo_no === mo)
		if (deltas.length === 0) continue
		const order = orders.get(mo)
		const record = snapshot.audit.records.find((item) => item.mo_no === mo)
		const defaults: MoSwapPlan['audit'][number]['defaults'] = []
		for (const [size, values] of Object.entries(order.size_ledger)) {
			if (record && Object.hasOwn(record.size_ledger, size)) continue
			const delta = deltas.find((change) => change.size_numcode === size)
			defaults.push({
				size_numcode: size,
				order_qty: values.order_qty,
				beginning_inventory_qty: 0,
				...(delta ? {} : { stocked_in_qty: 0 }),
				...(delta?.shipped_out_qty ? {} : { shipped_out_qty: 0 }),
				supplemental_stocked_in_qty: 0,
				supplemental_shipped_out_qty: 0
			})
		}
		audit.push({
			mo_no: mo,
			year_month: snapshot.audit.year_month,
			revision: record ? (record.revision ?? 0) : null,
			defaults,
			ledger: deltas
		})
	}

	const matches = new Map(snapshot.matches.map((match) => [match.epc, match]))
	if (matches.size !== snapshot.matches.length) throw new Error('Exchange snapshot contains duplicate matches')
	const match_changes: MoSwapPlan['match_changes'] = epcs.map(({ epc }) => {
		const match = matches.get(epc)
		return {
			epc,
			expected_revision: match ? (match.revision ?? 0) : null,
			set: match ? { old_mo_no: match.mo_no, mo_no: targetMo } : null
		}
	})

	const epc_changes = epcs.map(({ epc, revision }) => ({
		epc,
		expected_revision: revision ?? 0,
		set: { mo_no: targetMo }
	}))
	return {
		epcs,
		epc_changes,
		orders: snapshot.orders,
		ledger,
		target_mo: targetMo,
		history_sizes,
		audit,
		match_changes
	}
}
