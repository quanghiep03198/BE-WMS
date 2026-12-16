import { Processor, WorkerHost } from '@nestjs/bullmq'
import { CommandBus } from '@nestjs/cqrs'
import { Job } from 'bullmq'
import { z } from 'zod'

import { BulkWriteInventoryCommand } from '@modules/finished-goods/application/commands/bulk-write-inventory/bulk-write-inventory.command'
import { IMPORT_INOUTBOUND_EPCS_QUEUE } from '..'

const importJobSchema = z.object({
	version: z.literal(1),
	action: z.enum(['inbound', 'outbound']),
	deviceSerialNumber: z.string().min(1),
	epcs: z.array(z.string().refine((epc) => Array.from(epc).length === 24)).min(1)
})

@Processor(IMPORT_INOUTBOUND_EPCS_QUEUE)
export class ImportInoutboundEpcsConsumer extends WorkerHost {
	constructor(private readonly commandBus: CommandBus) {
		super()
	}

	async process(job: Job<unknown>): Promise<void> {
		if (Array.isArray(job.data))
			throw new Error('Legacy CSV import job cannot identify the device; re-upload the CSV files')
		const parsed = importJobSchema.safeParse(job.data)
		if (!parsed.success) throw new Error('Invalid CSV import job; re-upload the CSV files')
		const { action, deviceSerialNumber, epcs } = parsed.data
		await this.commandBus.execute(
			new BulkWriteInventoryCommand({
				action,
				payload: {
					sn: deviceSerialNumber,
					data: {
						id: 'csv-import',
						tagList: epcs.map((epc) => ({ epc, ant: 0, firstAnt: 0, firstTime: 0, lastTime: 0 }))
					}
				}
			})
		)
	}
}
