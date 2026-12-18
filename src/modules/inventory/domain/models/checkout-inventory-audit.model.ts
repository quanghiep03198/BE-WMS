import { AggregateRoot } from '@nestjs/cqrs'
import { addMonths, format } from 'date-fns'

import { InventoryClosureStatus } from '../constants'
import { CheckedOutInventoryEvent } from '../events/checked-out-inventory/checked-out-inventory.event'
import {
	AlreadyCheckedOutException,
	CheckoutNotAvailableException,
	CheckoutNotRollbackableException,
	CheckoutTimeNotElapsedException,
	EarlierInventoryMonthPendingException,
	EarlierRollbackUnresolvedException,
	InventoryNotEligibleForCheckoutException,
	ManualCheckoutRequiresRollbackException,
	NextInventoryMonthCompletedException,
	RollbackNotAvailableException
} from '../exceptions'
import { mergeRollbackInventory } from './inventory-audit-rollback-merge'
import { getInventoryClosureSchedule } from './inventory-closure-schedule'

export interface CheckoutInventorySize {
	order_qty: number
	beginning_inventory_qty: number | null
	stocked_in_qty: number
	shipped_out_qty: number
	supplemental_stocked_in_qty: number
	supplemental_shipped_out_qty: number
}

export interface CheckoutInventoryRecord {
	mo_no: string
	year_month: string
	inventory_closure_status: 'pending' | 'completed'
	checked_out_at?: Date | null
	size_ledger: Record<string, CheckoutInventorySize>
	supplemental_edit_fields?: Record<
		string,
		Partial<Record<'supplemental_stocked_in_qty' | 'supplemental_shipped_out_qty', boolean>>
	>
	[key: string]: unknown
}

export interface CheckoutInventorySources {
	nextMonth: string
	includeCompletedOrders: boolean
	audits: CheckoutInventoryRecord[]
	orders: Array<{
		mo_no: string
		order_qty?: number | null
		size_ledger?: Record<string, { shipped_out_qty?: number | null } | null> | null
	}>
	dailyStock: Array<{
		mo_no: string
		size_ledger?: Record<
			string,
			{ stocked_in_qty?: number | null; total_return_tx?: number | null; total_recall_tx?: number | null } | null
		> | null
	}>
	previousShipping: CheckoutShippingRecord[]
	currentShipping: CheckoutShippingRecord[]
}

export interface CheckoutShippingRecord {
	shipping_progress?: Record<string, Record<string, number | { shipped_out_qty?: number | null } | null>> | null
}

export type CheckoutMode = 'manual' | 'automatic'

// Compensated two-sum preserves the rounding used by MongoDB's grouped $sum.
class QuantitySum {
	private total = 0
	private remainder = 0
	private simpleTotal = 0

	add(value: number): void {
		this.simpleTotal += value
		const combined = value + this.remainder
		this.remainder -= combined - value
		const total = this.total + combined
		const recovered = total - combined
		this.remainder += this.total - recovered + (combined - (total - recovered))
		this.total = total
	}

	get value(): number {
		return Number.isNaN(this.total) ? this.simpleTotal : this.total
	}
}

export class CheckOutInventoryAuditModel extends AggregateRoot {
	constructor(
		private readonly month: string,
		private readonly statuses: InventoryClosureStatus[]
	) {
		super()
	}

	static assertCheckoutAvailable(month: string, mode: CheckoutMode, now: Date): void {
		if (!getInventoryClosureSchedule(month, now)[mode === 'manual' ? 'manualCheckout' : 'automaticCheckout'])
			throw new CheckoutNotAvailableException()
	}

	static checkCheckoutState(month: string, mode: CheckoutMode, now: Date, rollbackMonth?: string): boolean {
		this.assertCheckoutAvailable(month, mode, now)
		const schedule = getInventoryClosureSchedule(month, now)
		if (rollbackMonth && rollbackMonth !== month && !(mode === 'automatic' && month < rollbackMonth))
			throw new EarlierRollbackUnresolvedException()
		if (mode === 'manual' && schedule.rollback && rollbackMonth !== month)
			throw new ManualCheckoutRequiresRollbackException()
		return !(mode === 'automatic' && schedule.rollback && rollbackMonth === month)
	}

	static assertEarlierMonthsComplete(hasEarlierPending: boolean): void {
		if (hasEarlierPending) throw new EarlierInventoryMonthPendingException()
	}

	static shouldCheckout(records: Array<{ inventory_closure_status: string }>, mode: CheckoutMode): boolean {
		if (
			mode === 'automatic' &&
			(records.length === 0 || records.every((record) => record.inventory_closure_status === 'completed'))
		)
			return false
		if (records.length === 0 || records.some((record) => record.inventory_closure_status !== 'pending'))
			throw new InventoryNotEligibleForCheckoutException()
		return true
	}

	static assertNextMonthOpen(
		month: string,
		nextMonth: string,
		records: Array<{ inventory_closure_status: string }>
	): void {
		if (records.some((record) => record.inventory_closure_status === 'completed'))
			throw new NextInventoryMonthCompletedException(month, nextMonth)
	}

	static assertRollbackAvailable(month: string, now: Date): void {
		if (!getInventoryClosureSchedule(month, now).rollback) throw new RollbackNotAvailableException()
	}

	static assertRollbackEligible(
		month: string,
		now: Date,
		records: Array<{ inventory_closure_status: string; checked_out_at?: Date | null }>
	): void {
		if (!this.canRollback(month, now, records)) throw new CheckoutNotRollbackableException()
	}

	static canRollback(
		month: string,
		now: Date,
		records: Array<{ inventory_closure_status: string; checked_out_at?: Date | null }>
	): boolean {
		return getInventoryClosureSchedule(month, now).rollback && this.isRollbackEligible(records)
	}

	static isRollbackEligible(
		records: Array<{ inventory_closure_status: string; checked_out_at?: Date | null }>
	): boolean {
		const checkedOutAt = records[0]?.checked_out_at
		return (
			checkedOutAt instanceof Date &&
			records.every(
				(record) =>
					record.inventory_closure_status === 'completed' &&
					record.checked_out_at instanceof Date &&
					record.checked_out_at.getTime() === checkedOutAt.getTime()
			)
		)
	}

	static generateNextMonthRecords(sources: CheckoutInventorySources): CheckoutInventoryRecord[] {
		const orders = new Map<string, CheckoutInventorySources['orders'][number]>()
		for (const order of sources.orders) if (!orders.has(order.mo_no)) orders.set(order.mo_no, order)
		const stockByMo = new Map<string, Record<string, QuantitySum>>()
		for (const daily of sources.dailyStock) {
			const totals = stockByMo.get(daily.mo_no) ?? {}
			for (const [size, item] of Object.entries(daily.size_ledger ?? {})) {
				if (item?.stocked_in_qty != null && item.total_return_tx != null && item.total_recall_tx != null) {
					totals[size] ??= new QuantitySum()
					totals[size].add(item.stocked_in_qty + item.total_return_tx - item.total_recall_tx)
				}
			}
			stockByMo.set(daily.mo_no, totals)
		}
		const shippingTotals = (records: CheckoutShippingRecord[]) => {
			const totals = new Map<string, Record<string, QuantitySum>>()
			for (const record of records) {
				for (const [mo, sizes] of Object.entries(record.shipping_progress ?? {})) {
					const moTotals = totals.get(mo) ?? {}
					for (const [size, value] of Object.entries(sizes ?? {})) {
						const qty = typeof value === 'number' ? value : value?.shipped_out_qty
						moTotals[size] ??= new QuantitySum()
						moTotals[size].add(typeof qty === 'number' ? qty : 0)
					}
					totals.set(mo, moTotals)
				}
			}
			return totals
		}
		const previousShipping = shippingTotals(sources.previousShipping)
		const currentShipping = shippingTotals(sources.currentShipping)
		return sources.audits.flatMap((audit) => {
			const order = orders.get(audit.mo_no)
			if (!sources.includeCompletedOrders && order) {
				const shipped = Object.values(order.size_ledger ?? {}).reduce(
					(total, item) => total + (item?.shipped_out_qty ?? 0),
					0
				)
				if (order.order_qty == null || order.order_qty - shipped <= 0) return []
			}
			const sizeLedger: Record<string, CheckoutInventorySize> = {}
			for (const [size, item] of Object.entries(audit.size_ledger)) {
				const beginning =
					item.beginning_inventory_qty == null ||
					item.stocked_in_qty == null ||
					item.shipped_out_qty == null ||
					item.supplemental_stocked_in_qty == null ||
					item.supplemental_shipped_out_qty == null
						? null
						: item.beginning_inventory_qty +
							item.stocked_in_qty +
							item.supplemental_stocked_in_qty -
							(item.shipped_out_qty + item.supplemental_shipped_out_qty) -
							(previousShipping.get(audit.mo_no)?.[size]?.value ?? 0)
				sizeLedger[size] = {
					order_qty: item.order_qty,
					beginning_inventory_qty: beginning,
					stocked_in_qty: stockByMo.get(audit.mo_no)?.[size]?.value ?? 0,
					shipped_out_qty: currentShipping.get(audit.mo_no)?.[size]?.value ?? 0,
					supplemental_stocked_in_qty: 0,
					supplemental_shipped_out_qty: 0
				}
			}
			const fields = { ...audit }
			for (const field of [
				'_id',
				'base_size_ledger_array',
				'daily_fluctuation',
				'previous_shipping_fluctuation',
				'current_shipping_fluctuation',
				'manufacturing_orders',
				'remaining_order_qty'
			])
				delete fields[field]
			return [
				{ ...fields, year_month: sources.nextMonth, inventory_closure_status: 'pending', size_ledger: sizeLedger }
			]
		})
	}

	static mergeLiveRecords(
		generated: CheckoutInventoryRecord[],
		live: CheckoutInventoryRecord[]
	): CheckoutInventoryRecord[] {
		const liveByMo = new Map(live.map((item) => [item.mo_no, item]))
		return generated.map((base) => {
			const current = liveByMo.get(base.mo_no)
			if (!current) return base
			const sizeLedger = { ...base.size_ledger, ...current.size_ledger }
			for (const [size, calculated] of Object.entries(base.size_ledger)) {
				const existing = current.size_ledger[size]
				if (existing)
					sizeLedger[size] = { ...existing, beginning_inventory_qty: calculated.beginning_inventory_qty }
			}
			return { ...base, ...current, size_ledger: sizeLedger }
		})
	}

	static mergeNextMonthRecords(
		nextMonth: string,
		generated: CheckoutInventoryRecord[],
		saved: CheckoutInventoryRecord[],
		live: CheckoutInventoryRecord[]
	): CheckoutInventoryRecord[] {
		const generatedByMo = new Map(generated.map((item) => [item.mo_no, item]))
		const savedByMo = new Map(saved.map((item) => [item.mo_no, item]))
		const liveByMo = new Map(live.map((item) => [item.mo_no, item]))
		const mos = new Set([...generatedByMo.keys(), ...savedByMo.keys(), ...liveByMo.keys()])
		return [...mos].map((mo) => {
			const base = generatedByMo.get(mo)
			const old = savedByMo.get(mo)
			const current = liveByMo.get(mo)
			const reference = base ?? current ?? old
			if (!reference) throw new Error('Missing inventory audit record')
			const sizes = new Set([
				...Object.keys(base?.size_ledger ?? {}),
				...Object.keys(old?.size_ledger ?? {}),
				...Object.keys(current?.size_ledger ?? {})
			])
			const sizeLedger: Record<string, CheckoutInventorySize> = {}
			for (const size of sizes) {
				const calculated = base?.size_ledger[size]
				const savedSize = old?.size_ledger[size]
				const currentSize = current?.size_ledger[size]
				const example = calculated ?? savedSize ?? currentSize
				if (!example) throw new Error('Missing inventory audit size')
				if (!savedSize && !currentSize) {
					sizeLedger[size] = example
					continue
				}
				const zero = {
					...example,
					stocked_in_qty: 0,
					shipped_out_qty: 0,
					supplemental_stocked_in_qty: 0,
					supplemental_shipped_out_qty: 0
				}
				sizeLedger[size] = mergeRollbackInventory(
					calculated ?? savedSize ?? example,
					savedSize ?? zero,
					currentSize ?? zero,
					current?.supplemental_edit_fields?.[size] ?? {}
				)
			}
			return {
				...reference,
				...base,
				...old,
				...current,
				year_month: nextMonth,
				inventory_closure_status: 'pending',
				size_ledger: sizeLedger
			}
		})
	}

	startTransaction() {
		const nextMonth = format(addMonths(new Date(this.month), 1), 'yyyy-MM')
		const currentMonth = format(new Date(), 'yyyy-MM')

		if (nextMonth !== currentMonth) throw new CheckoutTimeNotElapsedException()

		if (this.statuses.every((stt) => stt === InventoryClosureStatus.COMPLETED)) throw new AlreadyCheckedOutException()

		this.apply(new CheckedOutInventoryEvent(this.month))
	}
}
