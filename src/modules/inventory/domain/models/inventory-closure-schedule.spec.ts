import { getInventoryClosureSchedule } from './inventory-closure-schedule'

describe('monthly inventory closure schedule', () => {
	it.each([
		['2026-12-01T00:00:00', true, false, false],
		['2026-12-01T23:59:59', true, false, false],
		['2026-12-02T00:00:00', true, true, true],
		['2026-12-02T23:59:59', true, true, true],
		['2026-12-03T00:00:00', false, true, false]
	])('applies the correct policy at %s', (date, manual, automatic, rollback) => {
		expect(getInventoryClosureSchedule('2026-11', new Date(date))).toEqual({
			manualCheckout: manual,
			automaticCheckout: automatic,
			rollback
		})
	})

	it('never permits checkout or rollback for months before the previous month', () => {
		expect(getInventoryClosureSchedule('2026-10', new Date('2026-12-02T12:00:00'))).toEqual({
			manualCheckout: false,
			automaticCheckout: false,
			rollback: false
		})
	})
})
