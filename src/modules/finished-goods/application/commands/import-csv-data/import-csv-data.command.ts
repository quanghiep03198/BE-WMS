import { Command } from '@nestjs/cqrs'

import { CsvImportFile, InvalidCsvEpc } from './csv-import-parser'

export class ImportCsvDataCommand extends Command<{ jobId: string; invalidEpcs: InvalidCsvEpc[] }> {
	constructor(
		public readonly files: CsvImportFile[],
		public readonly deviceSerialNumber: string
	) {
		super()
	}
}
