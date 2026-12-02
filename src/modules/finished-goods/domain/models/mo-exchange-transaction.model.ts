import { AggregateRoot } from '@nestjs/cqrs'
import { ExchangedManufacturingOrderEvent } from '../events/exchanged-manufacturing-order/exchanged-manufacturing-order.event'
import { ExcessInboundOrderException } from '../exceptions/excess-order.exception'
import {
	MismatchingMoSpecsException,
	MismatchingSizeNumberException,
	NoExchangableEpcException
} from '../exceptions/mo-exchange-tx.exception'
import { SizeNumber } from '../value-objects/size-number.vo'
import type { MoSizeProgress } from './mo-size-progress'

export class MoExchangeTransaction extends AggregateRoot {
	constructor(
		private readonly sourceMos: Array<{
			epcs: Array<string>
			mo_no: string
			factory_shoes_style: string
			color_sn: string
			sizes: Array<SizeNumber>
			stocked_in_sizes: Array<{ size_numcode: SizeNumber; qty: number }>
		}>,
		private readonly targetMo: {
			mo_no: string
			factory_shoes_style: string
			color_sn: string
			sizes: Array<SizeNumber>
		},
		private readonly targetInventory: MoSizeProgress[]
	) {
		super()
	}

	public startTransaction() {
		const pendingExchangeSkus = this.getPendingExchangeSkus()

		if (pendingExchangeSkus.length === 0) throw new NoExchangableEpcException()

		const isMoSpecsMatching = this.sourceMos.every((sourceMo) => {
			return (
				sourceMo.factory_shoes_style === this.targetMo.factory_shoes_style &&
				sourceMo.color_sn === this.targetMo.color_sn
			)
		})
		if (!isMoSpecsMatching) {
			throw new MismatchingMoSpecsException()
		}

		const isSizeNumberMatching = this.sourceMos.every((sourceMo) => {
			return sourceMo.sizes.every((sourceSize) => {
				return this.targetMo.sizes.some((targetSize) => sourceSize.isEqual(targetSize))
			})
		})

		if (!isSizeNumberMatching) {
			throw new MismatchingSizeNumberException()
		}

		const inboundBySize = new Map<string, number>()
		for (const source of this.sourceMos) {
			if (source.mo_no === this.targetMo.mo_no) continue
			for (const { size_numcode, qty } of source.stocked_in_sizes) {
				const size = size_numcode.normalize()
				inboundBySize.set(size, (inboundBySize.get(size) ?? 0) + qty)
			}
		}
		const excessedOrderSizes = [...inboundBySize].flatMap(([size, qty]) => {
			const progress = this.targetInventory.find((item) => item.size_numcode.isEqual(new SizeNumber(size)))
			const effectiveInbound = progress && progress.instock_qty + progress.shipped_out_qty
			if (
				progress &&
				Number.isFinite(progress.order_qty) &&
				Number.isFinite(effectiveInbound) &&
				effectiveInbound + qty <= progress.order_qty
			)
				return []
			return [{ size_numcode: size, missing_qty: progress ? progress.order_qty - effectiveInbound - qty : -qty }]
		})
		if (excessedOrderSizes.length) throw new ExcessInboundOrderException('', { cause: excessedOrderSizes })

		this.apply(new ExchangedManufacturingOrderEvent(pendingExchangeSkus, this.getTargetMo()))

		return pendingExchangeSkus
	}

	protected getTargetMo(): string {
		return this.targetMo.mo_no
	}

	protected standardizeSizeNumber(size: string): string {
		return Number.parseFloat(size).toString()
	}

	protected getPendingExchangeSkus(): string[] {
		return this.sourceMos.flatMap((mo) => mo.epcs)
	}
}
