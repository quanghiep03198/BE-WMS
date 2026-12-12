import { BadRequestException } from '@nestjs/common'

export interface CsvImportFile {
	originalname: string
	buffer: Buffer
}

export interface InvalidCsvEpc {
	filename: string
	line: number
	epc: string
}

const HEADER = [
	'ant',
	'direction',
	'epc',
	'firstAnt',
	'firstTime',
	'humString',
	'lastTime',
	'rssi',
	'tempString',
	'tid',
	'victoryAnt'
]

export function parseCsvImport(files: CsvImportFile[]): { epcs: string[]; invalidEpcs: InvalidCsvEpc[] } {
	const epcs = new Set<string>()
	const invalidEpcs: InvalidCsvEpc[] = []
	for (const file of files) {
		let text: string
		try {
			text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer)
		} catch {
			throw new BadRequestException(`Invalid UTF-8 CSV: ${file.originalname}`)
		}

		let state: 'start' | 'plain' | 'quoted' | 'closed' = 'start'
		let field = ''
		let fields: string[] = []
		let line = 1
		let recordLine = 1
		let epcLine = 1
		let headerSeen = false
		let hasRecordData = false

		const finishRecord = () => {
			fields.push(field)
			if (!headerSeen) {
				if (fields.length !== HEADER.length || fields.some((value, index) => value !== HEADER[index]))
					throw new BadRequestException(`Invalid CSV header: ${file.originalname}`)
				headerSeen = true
			} else {
				if (fields.length !== HEADER.length)
					throw new BadRequestException(`Invalid CSV row in ${file.originalname} at line ${recordLine}`)
				const epc = fields[2]
				if (Array.from(epc).length === 24) epcs.add(epc)
				else invalidEpcs.push({ filename: file.originalname, line: epcLine, epc })
			}
			fields = []
			field = ''
			state = 'start'
			hasRecordData = false
		}

		for (let i = 0; i < text.length; i++) {
			const char = text[i]
			if (state === 'quoted') {
				if (char === '"') {
					if (text[i + 1] === '"') {
						field += '"'
						i++
					} else state = 'closed'
				} else if (char === '\r' || char === '\n') {
					field += char
					if (char === '\r' && text[i + 1] === '\n') field += text[++i]
					line++
				} else field += char
				continue
			}
			if (char === ',' || char === '\r' || char === '\n') {
				if (char === ',') {
					fields.push(field)
					if (fields.length === 2) epcLine = line
					field = ''
					state = 'start'
					hasRecordData = true
				} else {
					finishRecord()
					if (char === '\r' && text[i + 1] === '\n') i++
					line++
					recordLine = line
				}
			} else if (char === '"' && state === 'start') {
				state = 'quoted'
				hasRecordData = true
			} else if (char === '"' || state === 'closed') {
				throw new BadRequestException(`Invalid CSV quoting in ${file.originalname} at line ${recordLine}`)
			} else {
				field += char
				state = 'plain'
				hasRecordData = true
			}
		}
		if (state === 'quoted')
			throw new BadRequestException(`Unclosed CSV quote in ${file.originalname} at line ${recordLine}`)
		if (hasRecordData || fields.length > 0) finishRecord()
		if (!headerSeen) throw new BadRequestException(`Missing CSV header: ${file.originalname}`)
	}
	return { epcs: [...epcs], invalidEpcs }
}
