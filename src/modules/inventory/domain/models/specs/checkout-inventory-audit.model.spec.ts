import { EarlierRollbackUnresolvedException, ManualCheckoutRequiresRollbackException } from '../../exceptions'
import { CheckOutInventoryAuditModel } from '../checkout-inventory-audit.model'

describe('checkout inventory audit calculation', () => {
	it('preserves the rollback review-day checkout rules', () => {
		const reviewDay = new Date(2026, 11, 2, 12)
		expect(() => CheckOutInventoryAuditModel.checkCheckoutState('2026-11', 'manual', reviewDay)).toThrow(
			ManualCheckoutRequiresRollbackException
		)
		expect(CheckOutInventoryAuditModel.checkCheckoutState('2026-11', 'automatic', reviewDay, '2026-11')).toBe(false)
		expect(CheckOutInventoryAuditModel.checkCheckoutState('2026-11', 'manual', reviewDay, '2026-11')).toBe(true)
		expect(() => CheckOutInventoryAuditModel.checkCheckoutState('2026-11', 'manual', reviewDay, '2026-10')).toThrow(
			EarlierRollbackUnresolvedException
		)
	})

	it('allows rollback only when every record shares the same completed checkout', () => {
		const checkedOut = new Date('2026-12-01T10:00:00Z')
		const first = { inventory_closure_status: 'completed', checked_out_at: checkedOut }
		expect(
			CheckOutInventoryAuditModel.isRollbackEligible([first, { ...first, checked_out_at: new Date(checkedOut) }])
		).toBe(true)
		expect(
			CheckOutInventoryAuditModel.isRollbackEligible([
				first,
				{ ...first, checked_out_at: new Date(checkedOut.getTime() + 1) }
			])
		).toBe(false)
		expect(CheckOutInventoryAuditModel.isRollbackEligible([])).toBe(false)
		expect(CheckOutInventoryAuditModel.isRollbackEligible([first, { inventory_closure_status: 'pending' }])).toBe(
			false
		)
	})

	it('calculates the next month from raw order, inbound and shipping records', () => {
		const result = CheckOutInventoryAuditModel.generateNextMonthRecords({
			nextMonth: '2026-12',
			includeCompletedOrders: false,
			audits: [
				{
					mo_no: 'MO-1',
					year_month: '2026-11',
					inventory_closure_status: 'pending',
					size_ledger: {
						'8': {
							order_qty: 100,
							beginning_inventory_qty: 10,
							stocked_in_qty: 5,
							shipped_out_qty: 1,
							supplemental_stocked_in_qty: 3,
							supplemental_shipped_out_qty: 0
						}
					}
				}
			],
			orders: [{ mo_no: 'MO-1', order_qty: 100, size_ledger: { '8': { shipped_out_qty: 20 } } }],
			dailyStock: [
				{ mo_no: 'MO-1', size_ledger: { '8': { stocked_in_qty: 7, total_return_tx: 2, total_recall_tx: 1 } } }
			],
			previousShipping: [{ shipping_progress: { 'MO-1': { '8': 2 } } }],
			currentShipping: [{ shipping_progress: { 'MO-1': { '8': { shipped_out_qty: 4 } } } }]
		})
		expect(result[0].size_ledger['8']).toEqual({
			order_qty: 100,
			beginning_inventory_qty: 15,
			stocked_in_qty: 8,
			shipped_out_qty: 4,
			supplemental_stocked_in_qty: 0,
			supplemental_shipped_out_qty: 0
		})
	})

	it('excludes fully shipped orders only for ordinary manual checkout', () => {
		const audit = {
			mo_no: 'MO-1',
			year_month: '2026-11',
			inventory_closure_status: 'pending' as const,
			size_ledger: {
				'8': {
					order_qty: 10,
					beginning_inventory_qty: 2,
					stocked_in_qty: 0,
					shipped_out_qty: 0,
					supplemental_stocked_in_qty: 0,
					supplemental_shipped_out_qty: 0
				}
			}
		}
		const raw = {
			nextMonth: '2026-12',
			audits: [audit],
			orders: [{ mo_no: 'MO-1', order_qty: 10, size_ledger: { '8': { shipped_out_qty: 10 } } }],
			dailyStock: [],
			previousShipping: [],
			currentShipping: []
		}
		expect(CheckOutInventoryAuditModel.generateNextMonthRecords({ ...raw, includeCompletedOrders: false })).toEqual(
			[]
		)
		expect(
			CheckOutInventoryAuditModel.generateNextMonthRecords({ ...raw, includeCompletedOrders: true })
		).toHaveLength(1)
		expect(
			CheckOutInventoryAuditModel.generateNextMonthRecords({ ...raw, orders: [], includeCompletedOrders: false })
		).toHaveLength(1)
	})

	it('merges rollback snapshots with new movements and the latest manual adjustment', () => {
		const size = {
			order_qty: 100,
			beginning_inventory_qty: 17,
			stocked_in_qty: 0,
			shipped_out_qty: 0,
			supplemental_stocked_in_qty: 0,
			supplemental_shipped_out_qty: 0
		}
		const record = {
			mo_no: 'MO-1',
			year_month: '2026-12',
			inventory_closure_status: 'pending' as const,
			size_ledger: { '8': size }
		}
		const result = CheckOutInventoryAuditModel.mergeNextMonthRecords(
			'2026-12',
			[record],
			[{ ...record, size_ledger: { '8': { ...size, stocked_in_qty: 5, supplemental_stocked_in_qty: 3 } } }],
			[
				{
					...record,
					size_ledger: { '8': { ...size, stocked_in_qty: 2, supplemental_stocked_in_qty: 1 } },
					supplemental_edit_fields: { '8': { supplemental_stocked_in_qty: true } }
				}
			]
		)
		expect(result[0].size_ledger['8']).toMatchObject({
			beginning_inventory_qty: 17,
			stocked_in_qty: 7,
			supplemental_stocked_in_qty: 1
		})
	})

	it('keeps current-month movements while replacing their beginning balance', () => {
		const size = {
			order_qty: 100,
			beginning_inventory_qty: 17,
			stocked_in_qty: 4,
			shipped_out_qty: 1,
			supplemental_stocked_in_qty: 2,
			supplemental_shipped_out_qty: 0
		}
		const base = {
			mo_no: 'MO-1',
			year_month: '2026-12',
			inventory_closure_status: 'pending' as const,
			size_ledger: { '8': size }
		}
		const live = { ...base, size_ledger: { '8': { ...size, beginning_inventory_qty: 3, stocked_in_qty: 9 } } }
		expect(CheckOutInventoryAuditModel.mergeLiveRecords([base], [live])[0].size_ledger['8']).toMatchObject({
			beginning_inventory_qty: 17,
			stocked_in_qty: 9,
			supplemental_stocked_in_qty: 2
		})
	})
})
