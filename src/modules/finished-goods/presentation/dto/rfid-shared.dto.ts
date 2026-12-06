import z from 'zod'

export const deleteEpcValidator = z.array(z.string().nonempty()).nonempty()

export const readerPostDataValidator = z.object({
	method: z.string().optional(),
	sn: z.string().optional(),
	timestamp: z.string().nullable().optional(),
	data: z.object({
		id: z.string(),
		timestamp: z.string().optional(),
		temperature: z.string().optional(),
		tagList: z
			.array(
				z.object({
					ant: z.number(),
					epc: z.string().nonempty(),
					firstAnt: z.number(),
					firstTime: z.number(),
					lastTime: z.number(),
					direction: z.string().optional(),
					rssi: z.string().optional()
				})
			)
			.nonempty()
	})
})

export const getEpcBySizeValidator = z.object({
	'mo_no:eq': z.string(),
	'size_numcode:eq': z.string()
})

export const uploadDataValidator = z.object({
	station: z
		.string()
		.nonempty()
		.transform((val) => val.toUpperCase())
})

export const restoreArchivedEpcValidator = z.array(z.string().nonempty()).nonempty()

export type PostReaderDataDTO = z.infer<typeof readerPostDataValidator>
export type DeleteScannedEpcDTO = z.infer<typeof deleteEpcValidator>
export type FindEpcBySizeDTO = z.infer<typeof getEpcBySizeValidator>
export type UploadDataDTO = z.infer<typeof uploadDataValidator>
export type RestoreArchivedEpcsDTO = z.infer<typeof restoreArchivedEpcValidator>
