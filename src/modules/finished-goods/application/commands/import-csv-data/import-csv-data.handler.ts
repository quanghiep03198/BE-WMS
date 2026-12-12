import {
	IRFIDDeviceRepository,
	RFID_DEVICE_REPOSITORY
} from '@modules/rfid-device/application/ports/rfid-device.repository.port'
import { InjectQueue } from '@nestjs/bullmq'
import { BadRequestException, Inject } from '@nestjs/common'
import { Queue } from 'bullmq'

import { StockFlow } from '@modules/finished-goods/domain/types'
import { IMPORT_INOUTBOUND_EPCS_QUEUE } from '@modules/finished-goods/infrastructure/queues'
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs'
import { parseCsvImport } from './csv-import-parser'
import { ImportCsvDataCommand } from './import-csv-data.command'

@CommandHandler(ImportCsvDataCommand)
export class CsvImportDataHandler implements ICommandHandler<ImportCsvDataCommand> {
	constructor(
		@Inject(RFID_DEVICE_REPOSITORY) private readonly rfidDeviceRepository: IRFIDDeviceRepository,
		@InjectQueue(IMPORT_INOUTBOUND_EPCS_QUEUE) private readonly importDataQueue: Queue
	) {}

	async execute({ files, deviceSerialNumber }: ImportCsvDataCommand) {
		const device = await this.rfidDeviceRepository.findOneByDeviceSn(deviceSerialNumber)
		if (!device) throw new BadRequestException('RFID device not found')
		const station = device.station_no
		const action: StockFlow | undefined = station?.endsWith('WH101')
			? 'inbound'
			: station?.endsWith('WH103')
				? 'outbound'
				: undefined
		if (!action) throw new BadRequestException('Unsupported RFID device station')

		const { epcs, invalidEpcs } = parseCsvImport(files)
		if (epcs.length === 0) throw new BadRequestException({ message: 'No valid EPCs in CSV files', invalidEpcs })
		const job = await this.importDataQueue.add('UPLOAD_DATA', {
			version: 1,
			action,
			deviceSerialNumber,
			epcs
		})
		return { jobId: job.id, invalidEpcs }
	}
}
