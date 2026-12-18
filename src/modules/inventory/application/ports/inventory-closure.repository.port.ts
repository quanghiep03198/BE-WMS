import {
	CheckoutInventoryRecord,
	CheckoutInventorySources
} from '@modules/inventory/domain/models/checkout-inventory-audit.model'

export interface InventoryClosureState {
	rollback_month?: string
}

export interface IInventoryClosureRepository {
	withClosureLock<T>(callback: (owner: string) => Promise<T>): Promise<T>
	withClosureTransaction<T>(callback: () => Promise<T>): Promise<T>
	prepareClosure(months: string[]): Promise<void>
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
	fenceClosureLock(owner: string): Promise<void>
}

export const INVENTORY_CLOSURE_REPOSITORY = Symbol('IInventoryClosureRepository')
