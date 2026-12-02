import { format } from 'date-fns'
import { z } from 'zod'
import { DevtoolError } from './config'

export const flowSchema = z.enum(['inbound', 'outbound'])
export type StockFlow = z.infer<typeof flowSchema>
export const DEVICES = [
	{ key: 'GL1_101', sn: 'd56f07f5', flow: 'inbound' },
	{ key: 'GL1_103', sn: 'X600000000009626', flow: 'outbound' },
	{ key: 'GL3_101', sn: 'c6a307dc', flow: 'inbound' },
	{ key: 'GL3_103', sn: '4233521261', flow: 'outbound' },
	{ key: 'GL4_101', sn: 'ca6bd3d3', flow: 'inbound' },
	{ key: 'GL4_103', sn: 'X600000000009479', flow: 'outbound' }
] as const
export type DeviceKey = (typeof DEVICES)[number]['key']
export const epcsSchema = z
	.array(z.string().trim().min(1))
	.min(1)
	.refine((epcs) => new Set(epcs).size === epcs.length, 'EPCs must be unique')

export function validateDevice(key: string, flow: StockFlow): DeviceKey {
	const device = DEVICES.find((item) => item.key === key && item.flow === flow)
	if (!device) throw new DevtoolError('Device does not belong to the selected flow')
	return device.key
}

export function buildReaderPayload(deviceKey: DeviceKey, input: readonly string[], now = new Date()) {
	const device = DEVICES.find((item) => item.key === deviceKey)
	if (!device) throw new DevtoolError('Unknown reader')
	const epcs = epcsSchema.parse(input)
	return {
		method: 'device_report_probe_data',
		sn: device.sn,
		timestamp: now.toISOString(),
		data: {
			timestamp: format(now, 'yyyy-MM-dd HH:mm:ss'),
			id: device.sn,
			temperature: '0',
			tagList: epcs.map((epc) => ({
				direction: '0',
				firstTime: now.getTime(),
				lastTime: now.getTime(),
				ant: 1,
				firstAnt: 1,
				rssi: '0',
				epc
			}))
		}
	}
}
export type ReaderPayload = ReturnType<typeof buildReaderPayload>

export function readerEndpoint(baseUrl: string, flow: StockFlow): string {
	return new URL(`${baseUrl.replace(/\/+$/, '')}/api/rfid/${flow}/post-data`).toString()
}
