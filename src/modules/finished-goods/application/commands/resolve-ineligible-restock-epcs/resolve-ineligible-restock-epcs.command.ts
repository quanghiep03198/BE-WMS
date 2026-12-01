import { Command } from '@nestjs/cqrs'

export class ResolveIneligibleRestockEpcsCommand extends Command<void> {
	constructor(
		public readonly deviceSerialNumber: string,
		public readonly manufacturingOrder: string
	) {
		super()
	}
}
