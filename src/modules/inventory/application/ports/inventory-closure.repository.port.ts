import { InventoryClosureStatus } from '@modules/inventory/domain/constants'
import {
	CheckoutInventoryRecord,
	CheckoutInventorySources
} from '@modules/inventory/domain/models/checkout-inventory-audit.model'

export interface InventoryClosureState {
	rollback_month?: string
}

/** Persistence, transaction and lock operations required by inventory closure. */
export interface IInventoryClosureRepository {
	/** Holds the closure lock during the callback and supplies its ownership token. */
	withClosureLock<T>(callback: (owner: string) => Promise<T>): Promise<T>
	/** Executes the callback in a new closure transaction; failures abort its writes. */
	withClosureTransaction<T>(callback: () => Promise<T>): Promise<T>
	prepareClosure(months: string[]): Promise<void>
	getInventoryAuditClosureStatus(month: string): Promise<InventoryClosureStatus[]>
	getClosureState(): Promise<InventoryClosureState | null>
	findOldestPendingMonth(throughMonth: string): Promise<string | undefined>
	hasEarlierPendingMonth(month: string): Promise<boolean>
	getClosureRecords(month: string): Promise<CheckoutInventoryRecord[]>
	getCheckoutSources(
		month: string,
		nextMonth: string,
		mos: string[]
	): Promise<Pick<CheckoutInventorySources, 'orders' | 'dailyStock' | 'previousShipping' | 'currentShipping'>>
	getRollbackSnapshots(month: string): Promise<CheckoutInventoryRecord[]>
	persistRollback(month: string, currentMonth: string, snapshot: CheckoutInventoryRecord[]): Promise<void>
	persistCheckout(
		month: string,
		nextMonth: string,
		records: CheckoutInventoryRecord[],
		rollback: boolean
	): Promise<void>
	/** Verifies lock ownership and expiry inside the transaction before commit. */
	fenceClosureLock(owner: string): Promise<void>
}

export const INVENTORY_CLOSURE_REPOSITORY = Symbol('IInventoryClosureRepository')
