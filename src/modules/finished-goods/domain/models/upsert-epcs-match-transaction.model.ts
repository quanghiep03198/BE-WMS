import { AggregateRoot } from '@nestjs/cqrs'
import { format } from 'date-fns'

import { FALLBACK_VALUE } from '@common/constants'
import { TManufacturingOrder } from '@modules/order/types'
import { UpsertedEpcsMatchEvent } from '../events/upserted-epcs-match/upserted-epcs-match.event'
import {
	MismatchingMoSpecsException,
	MismatchingSizeNumberException,
	NoExchangableEpcException,
	NoExchangableMoException
} from '../exceptions/mo-exchange-tx.exception'
import { UpsertEpcsMatchData } from '../types'
import { SizeNumber } from '../value-objects/size-number.vo'
import { planMoUpsert, type MoSwapPlan, type MoSwapSnapshot } from './mo-swap-plan'

export type UpsertEpcInformationPayload = Array<{
	epc: string
	mo_no: string
	factory_shoes_style: string
	color_sn: string
	size_numcode: string
}>

const TIMESTAMP_FORMAT = 'yyyy-MM-dd HH:mm:ss'

const DEFAULTS = {
	sizeSumQty: 1,
	sizeQty: 1,
	sizeCode: '',
	moSeq: '001',
	orNo: '',
	orCustPo: ''
} as const

export class UpsertEpcsMatchTransaction extends AggregateRoot {
	constructor(
		public readonly pendingExchangeEpcs: UpsertEpcInformationPayload,
		public readonly targetMo: TManufacturingOrder,
		public readonly targetSizeNumber: string
	) {
		super()
	}

	public upsertMatch(now: Date = new Date()) {
		this.assertHasTargetMo()
		this.assertHasPendingEpcs()
		this.assertConsistentWithTargetMo()

		const payload = this.buildPayload(now)

		this.apply(new UpsertedEpcsMatchEvent(payload))

		return { getPayload: () => payload }
	}

	public swap(snapshot: MoSwapSnapshot, now: Date = new Date()): MoSwapPlan & { match_payload: UpsertEpcsMatchData } {
		this.assertHasTargetMo()
		this.assertHasPendingEpcs()
		this.assertConsistentWithTargetMo()

		const plan = planMoUpsert(
			snapshot,
			this.pendingExchangeEpcs.map(({ epc }) => epc),
			this.targetMo.mo_no,
			this.targetSizeNumber
		)
		const payload = this.buildPayload(now)
		const byEpc = new Map(payload.map((item) => [item.epc, item]))
		for (const change of plan.match_changes) {
			const item = byEpc.get(change.epc)
			if (!item) throw new Error('Exchange payload does not match the selected EPCs')
			const set = {
				mo_no: item.mo_no,
				factory_code_produce: item.factory_code_produce,
				cust_shoes_style: item.cust_shoes_style,
				factory_shoes_style: item.factory_shoes_style,
				color_sn: item.color_sn,
				size_numcode: item.size_numcode
			}
			change.set = { ...(change.set?.old_mo_no !== undefined && { old_mo_no: change.set.old_mo_no }), ...set }
			const epcChange = plan.epc_changes.find(({ epc }) => epc === change.epc)
			if (!epcChange) throw new Error('Exchange plan does not match the selected EPCs')
			epcChange.set = set
		}
		this.apply(new UpsertedEpcsMatchEvent(payload))
		return { ...plan, match_payload: payload }
	}

	private assertHasTargetMo(): void {
		if (!this.targetMo) throw new NoExchangableMoException()
	}

	private assertHasPendingEpcs(): void {
		if (this.pendingExchangeEpcs.length === 0) throw new NoExchangableEpcException()
	}

	private assertConsistentWithTargetMo(): void {
		const targetStyle = this.requireString(this.targetMo.factory_shoes_style)
		const targetColor = this.requireString(this.targetMo.color_sn)
		const targetSizes = this.getTargetSizes()

		const isShoeStyleConsistent = this.pendingExchangeEpcs.every((epc) =>
			this.matchesOrFallback(epc.factory_shoes_style, targetStyle)
		)
		const isColorConsistent = this.pendingExchangeEpcs.every((epc) =>
			this.matchesOrFallback(epc.color_sn, targetColor)
		)
		const isSizeConsistent = this.pendingExchangeEpcs.every(
			(epc) =>
				epc.size_numcode === FALLBACK_VALUE ||
				targetSizes.some((targetSize) => targetSize.isEqual(new SizeNumber(epc.size_numcode)))
		)

		if (!isShoeStyleConsistent || !isColorConsistent) throw new MismatchingMoSpecsException()
		if (!isSizeConsistent) throw new MismatchingSizeNumberException()
	}

	private buildPayload(now: Date): UpsertEpcsMatchData {
		const timestamp = format(now, TIMESTAMP_FORMAT)
		const mo = this.targetMo

		// Đọc và validate thông tin MO đích một lần, không lặp lại cho từng EPC
		const target = {
			mo_no: mo.mo_no,
			factory_shoes_style: this.requireString(mo.factory_shoes_style),
			color_sn: this.requireString(mo.color_sn),
			factory_code_produce: this.requireString(mo.factory_code_produce),
			brand_name: this.requireString(mo.brand_name),
			mat_code: this.requireString(mo.mat_code),
			cust_shoes_style: this.requireString(mo.cust_shoes_style),
			size_numcode: this.targetSizeNumber,
			size_sumqty: mo.size_sumqty ?? DEFAULTS.sizeSumQty,
			size_qty: this.getTargetSizeQty(),
			mo_noseq: mo.mo_noseq ?? DEFAULTS.moSeq,
			or_no: mo.or_no ?? DEFAULTS.orNo,
			size_code: mo.size_code ?? DEFAULTS.sizeCode,
			or_cust_po: mo.or_cust_po ?? DEFAULTS.orCustPo
		}

		return this.pendingExchangeEpcs.map((item) => ({
			...target,
			epc: item.epc,
			sync_id: `${item.epc} - ${target.mo_no} - ${target.size_numcode}`,
			remark: this.buildRemark(item.mo_no, timestamp)
		}))
	}

	private buildRemark(sourceMoNo: string, timestamp: string): string {
		return sourceMoNo === FALLBACK_VALUE
			? `${timestamp} Info: Combined from WMS`
			: `${timestamp} Info: Exchanged from Manufacturing Order "${sourceMoNo}"`
	}

	private getTargetSizes(): SizeNumber[] {
		const sizes = this.targetMo.sizes
		if (!Array.isArray(sizes)) throw new MismatchingSizeNumberException()

		return sizes.map((size) => new SizeNumber(size.size_numcode))
	}

	private getTargetSizeQty(): number {
		const targetSize = new SizeNumber(this.targetSizeNumber)

		return (
			this.targetMo.sizes.find(({ size_numcode }) => new SizeNumber(size_numcode).isEqual(targetSize))?.size_qty ??
			DEFAULTS.sizeQty
		)
	}

	private matchesOrFallback(value: string, target: string): boolean {
		return value === FALLBACK_VALUE || value === target
	}

	private requireString(value: unknown): string {
		if (typeof value !== 'string') throw new MismatchingMoSpecsException()
		return value
	}
}
