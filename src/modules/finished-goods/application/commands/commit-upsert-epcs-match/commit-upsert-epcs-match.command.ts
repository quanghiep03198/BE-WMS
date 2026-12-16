import { Command } from '@nestjs/cqrs'

import { UpsertEpcsMatchData } from '@modules/finished-goods/domain/types'

export class CommitUpsertEpcsMatchCommand extends Command<void> {
	constructor(public readonly data: UpsertEpcsMatchData) {
		super()
	}
}
