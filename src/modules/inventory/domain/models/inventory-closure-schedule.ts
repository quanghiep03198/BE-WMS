import { format, subMonths } from 'date-fns'

export function inventoryClosureNow(): Date {
	return new Date()
}

export function getInventoryClosureSchedule(month: string, now: Date) {
	const previousMonth = format(subMonths(now, 1), 'yyyy-MM')
	const isPreviousMonth = month === previousMonth
	return {
		manualCheckout: isPreviousMonth && now.getDate() <= 2,
		automaticCheckout: month < previousMonth || (isPreviousMonth && now.getDate() >= 2),
		rollback: isPreviousMonth && now.getDate() === 2
	}
}
