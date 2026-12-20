import { Inject, Injectable } from '@nestjs/common'
import { addMonths, format, subMonths } from 'date-fns'

import {
	CheckOutInventoryAuditModel,
	CheckoutMode
} from '@modules/inventory/domain/models/checkout-inventory-audit.model'
import {
	getInventoryClosureSchedule,
	inventoryClosureNow
} from '@modules/inventory/domain/models/inventory-closure-schedule'
import { IInventoryClosureRepository, INVENTORY_CLOSURE_REPOSITORY } from '../ports/inventory-closure.repository.port'

/** Outcome of a closure attempt; a no-op does not persist checkout records. */
export interface InventoryClosureCheckoutResult {
	executed: boolean
	month: string
}

/** Coordinates checkout and rollback under a closure lock and transaction. */
@Injectable()
export class InventoryClosureService {
	constructor(@Inject(INVENTORY_CLOSURE_REPOSITORY) private readonly repository: IInventoryClosureRepository) {}

	/**
	 * Runs closure for the requested mode and reports whether checkout was performed.
	 * A no-op returns `executed: false`; errors propagate to the caller.
	 */
	async checkoutInventoryAudit(month: string, mode: CheckoutMode = 'manual'): Promise<InventoryClosureCheckoutResult> {
		return this.executeCheckout(month, mode, false)
	}

	/** Runs the manual command's eligibility checks inside the closure transaction. */
	async checkoutManualInventoryAudit(month: string): Promise<InventoryClosureCheckoutResult> {
		return this.executeCheckout(month, 'manual', true)
	}

	private async executeCheckout(
		month: string,
		mode: CheckoutMode,
		validateManualCommand: boolean
	): Promise<InventoryClosureCheckoutResult> {
		return this.repository.withClosureLock((owner) =>
			this.repository.withClosureTransaction(async () => {
				const now = inventoryClosureNow()
				if (validateManualCommand)
					CheckOutInventoryAuditModel.assertManualCommandEligible(
						month,
						await this.repository.getInventoryAuditClosureStatus(month),
						now
					)
				CheckOutInventoryAuditModel.assertCheckoutAvailable(month, mode, now)
				const nextMonth = format(addMonths(new Date(`${month}-01T00:00:00`), 1), 'yyyy-MM')
				await this.repository.prepareClosure([month, nextMonth])
				const state = await this.repository.getClosureState()
				if (
					!CheckOutInventoryAuditModel.checkCheckoutState(
						month,
						mode,
						inventoryClosureNow(),
						state?.rollback_month
					)
				)
					return { executed: false, month }
				CheckOutInventoryAuditModel.assertEarlierMonthsComplete(await this.repository.hasEarlierPendingMonth(month))
				const previous = await this.repository.getClosureRecords(month)
				if (!CheckOutInventoryAuditModel.shouldCheckout(previous, mode)) return { executed: false, month }
				const nextRecords = await this.repository.getClosureRecords(nextMonth)
				CheckOutInventoryAuditModel.assertNextMonthOpen(month, nextMonth, nextRecords)
				const raw = await this.repository.getCheckoutSources(
					month,
					nextMonth,
					previous.map((record) => record.mo_no)
				)
				const generated = CheckOutInventoryAuditModel.generateNextMonthRecords({
					...raw,
					nextMonth,
					includeCompletedOrders: mode === 'automatic' || state?.rollback_month === month,
					audits: previous
				})
				const rollback = state?.rollback_month === month
				const records = rollback
					? CheckOutInventoryAuditModel.mergeNextMonthRecords(
							nextMonth,
							generated,
							await this.repository.getRollbackSnapshots(month),
							nextRecords
						)
					: CheckOutInventoryAuditModel.mergeLiveRecords(generated, nextRecords)
				await this.repository.persistCheckout(month, nextMonth, records, rollback)
				await this.repository.fenceClosureLock(owner)
				return { executed: true, month }
			})
		)
	}

	/** Reopens an eligible checkout and saves the current month's records for re-checkout. */
	async rollbackCheckoutInventoryAudit(month: string): Promise<void> {
		await this.repository.withClosureLock((owner) =>
			this.repository.withClosureTransaction(async () => {
				const now = inventoryClosureNow()
				CheckOutInventoryAuditModel.assertRollbackAvailable(month, now)
				const currentMonth = format(now, 'yyyy-MM')
				await this.repository.prepareClosure([month, currentMonth])
				CheckOutInventoryAuditModel.assertRollbackEligible(
					month,
					inventoryClosureNow(),
					await this.repository.getClosureRecords(month)
				)
				const snapshot = await this.repository.getClosureRecords(currentMonth)
				await this.repository.persistRollback(month, currentMonth, snapshot)
				await this.repository.fenceClosureLock(owner)
			})
		)
	}

	/** Processes eligible pending months in order until none can be checked out. */
	async runScheduledCheckout(): Promise<void> {
		while (true) {
			const now = inventoryClosureNow()
			const previousMonth = format(subMonths(now, 1), 'yyyy-MM')
			const month = await this.repository.findOldestPendingMonth(previousMonth)
			if (!month) return
			const schedule = getInventoryClosureSchedule(month, now)
			if (!schedule.automaticCheckout) return
			const state = await this.repository.getClosureState()
			if (schedule.rollback && state?.rollback_month === month) return
			await this.checkoutInventoryAudit(month, 'automatic')
		}
	}
}
