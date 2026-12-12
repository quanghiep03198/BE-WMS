import { MemoryStorage } from '@blazity/nest-file-fastify'

export class CsvMemoryStorage extends MemoryStorage {
	override async handleFile(
		file: Parameters<MemoryStorage['handleFile']>[0],
		req: Parameters<MemoryStorage['handleFile']>[1]
	) {
		return { ...(await super.handleFile(file, req)), originalname: file.filename }
	}
}
