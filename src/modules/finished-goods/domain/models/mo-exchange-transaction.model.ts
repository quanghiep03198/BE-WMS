import { AggregateRoot } from '@nestjs/cqrs'

import { FinishedGoodsEpcStatus } from '../constants'
import { ExchangedManufacturingOrderEvent } from '../events/exchanged-manufacturing-order/exchanged-manufacturing-order.event'
import { ExcessInboundOrderException } from '../exceptions/excess-order.exception'
import {
	MismatchingMoSpecsException,
	MismatchingSizeNumberException,
	NoExchangableEpcException
} from '../exceptions/mo-exchange-tx.exception'
import { SizeNumber } from '../value-objects/size-number.vo'
import type { MoSizeProgress } from './mo-size-progress'
import { planMoExchange, type MoSwapCandidate, type MoSwapPlan, type MoSwapSnapshot } from './mo-swap-plan'

type SizeQuantity = { size_numcode: SizeNumber; qty: number }

type MoSpecs = {
	mo_no: string
	factory_shoes_style: string
	color_sn: string
	sizes: Array<SizeNumber>
}

type SourceMo = MoSpecs & {
	epcs: Array<string>
	stocked_in_sizes: Array<SizeQuantity>
	shipped_out_sizes: Array<SizeQuantity>
}

type TargetMo = MoSpecs

export class MoExchangeTransaction extends AggregateRoot {
	public static fromSnapshot(candidates: MoSwapCandidate[], targetMo: TargetMo): MoExchangeTransaction {
		const groups = new Map<string, SourceMo>()
		for (const candidate of candidates) {
			const key = JSON.stringify([candidate.mo_no, candidate.factory_shoes_style, candidate.color_sn])
			let group = groups.get(key)
			if (!group) {
				group = {
					mo_no: candidate.mo_no,
					factory_shoes_style: candidate.factory_shoes_style,
					color_sn: candidate.color_sn,
					epcs: [],
					sizes: [],
					stocked_in_sizes: [],
					shipped_out_sizes: []
				}
				groups.set(key, group)
			}
			const size = new SizeNumber(candidate.size_numcode)
			group.epcs.push(candidate.epc)
			if (!group.sizes.some((item) => item.isEqual(size))) group.sizes.push(size)
			if (candidate.status !== FinishedGoodsEpcStatus.SCANNING) continue
			const quantities =
				candidate.previous_status === FinishedGoodsEpcStatus.IN_STOCK
					? group.stocked_in_sizes
					: candidate.previous_status === FinishedGoodsEpcStatus.SHIPPED
						? group.shipped_out_sizes
						: undefined
			if (!quantities) continue
			const existing = quantities.find(({ size_numcode }) => size_numcode.isEqual(size))
			if (existing) existing.qty++
			else quantities.push({ size_numcode: size, qty: 1 })
		}
		return new MoExchangeTransaction([...groups.values()], targetMo, [])
	}

	constructor(
		private readonly sourceMos: Array<SourceMo>,
		private readonly targetMo: TargetMo,
		private readonly targetInventory: Array<MoSizeProgress>
	) {
		super()
	}

	public exchange(): string[] {
		const epcs = this.getPendingExchangeEpcs()
		if (epcs.length === 0) throw new NoExchangableEpcException()

		this.assertSpecsMatching()
		this.assertSizesMatching()
		this.assertSizesInLedger()
		this.assertNoExcessOrder()

		this.apply(new ExchangedManufacturingOrderEvent(epcs, this.targetMo.mo_no))

		return epcs
	}

	public swap(snapshot: MoSwapSnapshot): MoSwapPlan {
		const epcs = this.getPendingExchangeEpcs()
		if (epcs.length === 0) throw new NoExchangableEpcException()

		this.assertSpecsMatching()
		this.assertSizesMatching()
		const plan = planMoExchange(snapshot, epcs, this.targetMo.mo_no)
		this.apply(new ExchangedManufacturingOrderEvent(epcs, this.targetMo.mo_no))
		return plan
	}

	private getPendingExchangeEpcs(): string[] {
		return this.sourceMos.flatMap((mo) => mo.epcs)
	}

	private assertSpecsMatching(): void {
		const isMatching = this.sourceMos.every(
			(source) =>
				source.factory_shoes_style === this.targetMo.factory_shoes_style &&
				source.color_sn === this.targetMo.color_sn
		)
		if (!isMatching) throw new MismatchingMoSpecsException()
	}

	private assertSizesMatching(): void {
		const isMatching = this.sourceMos.every((source) =>
			source.sizes.every((sourceSize) => this.targetMo.sizes.some((targetSize) => sourceSize.isEqual(targetSize)))
		)
		if (!isMatching) throw new MismatchingSizeNumberException()
	}

	private assertSizesInLedger(): void {
		const isInLedger = this.sourceMos.every((source) =>
			source.sizes.every((size) => this.targetInventory.some((item) => item.size_numcode.isEqual(size)))
		)
		if (!isInLedger) throw new MismatchingSizeNumberException()
	}

	private assertNoExcessOrder(): void {
		const excessedSizes: Array<{ size_numcode: string; missing_qty: number }> = []

		for (const [size, incomingQty] of this.getIncomingQtyBySize()) {
			const progress = this.targetInventory.find((item) => item.size_numcode.isEqual(new SizeNumber(size)))

			if (!progress) {
				excessedSizes.push({ size_numcode: size, missing_qty: -incomingQty })
				continue
			}

			const currentInboundQty = progress.instock_qty + progress.shipped_out_qty
			const remainingQty = progress.order_qty - currentInboundQty
			const isComputable = Number.isFinite(progress.order_qty) && Number.isFinite(currentInboundQty)

			if (isComputable && incomingQty <= remainingQty) continue

			excessedSizes.push({ size_numcode: size, missing_qty: remainingQty - incomingQty })
		}

		if (excessedSizes.length > 0) throw new ExcessInboundOrderException('', { cause: excessedSizes })
	}

	/**
	 * Tổng số lượng (đã nhập + đã xuất) sẽ chuyển sang MO đích, gom theo size.
	 * Bỏ qua MO nguồn trùng MO đích vì không làm thay đổi số lượng của MO đích.
	 * TODO: hiện đang cộng toàn bộ số lượng của MO nguồn, chưa lọc theo các EPC được chọn.
	 */
	private getIncomingQtyBySize(): Map<string, number> {
		const incomingBySize = new Map<string, number>()

		for (const source of this.sourceMos) {
			if (source.mo_no === this.targetMo.mo_no) continue

			for (const { size_numcode, qty } of [...source.stocked_in_sizes, ...source.shipped_out_sizes]) {
				const size = size_numcode.normalize()
				incomingBySize.set(size, (incomingBySize.get(size) ?? 0) + qty)
			}
		}

		return incomingBySize
	}
}
