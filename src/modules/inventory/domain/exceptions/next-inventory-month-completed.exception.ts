export class NextInventoryMonthCompletedException extends Error {
	constructor(
		public readonly month: string,
		public readonly nextMonth: string
	) {
		super(`Cannot checkout ${month}: ${nextMonth} is already completed`)
		this.name = NextInventoryMonthCompletedException.name
	}
}
