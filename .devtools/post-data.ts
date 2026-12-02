import 'dotenv/config'
import { parseArgs } from 'node:util'
import { DEFAULT_SETTINGS, parseSettings } from './config'
import { withMongo } from './mongo'
import { flowSchema, validateDevice } from './rfid'
import { sendEpcs } from './scan'

async function main() {
	const { values } = parseArgs({
		options: {
			flow: { type: 'string', short: 'f' },
			device: { type: 'string', short: 'd' },
			mo: { type: 'string', short: 'm', default: '' },
			epcs: { type: 'string', short: 'e', default: '' },
			api: { type: 'string', default: DEFAULT_SETTINGS.apiBaseUrl },
			database: { type: 'string', default: process.env.MONGO_DB_NAME || DEFAULT_SETTINGS.database }
		}
	})
	const flow = flowSchema.parse(values.flow)
	const deviceKey = validateDevice(values.device || '', flow)
	const settings = parseSettings({ apiBaseUrl: values.api, database: values.database })
	const mos = values.mo
		.split(',')
		.map((value) => value.trim())
		.filter(Boolean)
	const selectedEpcs = values.epcs
		.split(',')
		.map((value) => value.trim())
		.filter(Boolean)
	const epcs = await withMongo(settings.database, async ({ db }) => {
		const collection = flow === 'inbound' ? 'finished_goods_epcs_match' : 'finished_goods_epcs'
		return db
			.collection(collection)
			.distinct<string>(
				'epc',
				flow === 'inbound'
					? { $or: [{ mo_no: { $in: mos } }, { epc: { $in: selectedEpcs } }] }
					: { mo_no: { $in: mos }, status: 'instock' }
			)
	})
	const result = await sendEpcs({ settings, flow, deviceKey, moNo: values.mo || '(explicit EPCs)', epcs })
	console.log('API accepted request; inventory processing is asynchronous:', result)
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : 'Posting failed')
	process.exitCode = 1
})
