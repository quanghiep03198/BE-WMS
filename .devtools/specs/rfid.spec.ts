import { parseSettings } from '../config'
import { buildReaderPayload, readerEndpoint, validateDevice } from '../rfid'

describe('reader requests', () => {
	it('preserves reader identifiers and the complete tag payload', () => {
		const now = new Date('2026-12-02T07:00:00Z')
		const payload = buildReaderPayload('GL4_101', [' ABC '], now)
		expect(payload).toMatchObject({
			method: 'device_report_probe_data',
			sn: 'ca6bd3d3',
			timestamp: '2026-12-02T07:00:00.000Z',
			data: {
				id: 'ca6bd3d3',
				temperature: '0',
				tagList: [
					{
						epc: 'ABC',
						ant: 1,
						firstAnt: 1,
						direction: '0',
						rssi: '0',
						firstTime: 1796194800000,
						lastTime: 1796194800000
					}
				]
			}
		})
		expect(buildReaderPayload('GL4_103', ['ABC'], now).sn).toBe('X600000000009479')
	})

	it('rejects wrong-flow devices and empty tags before posting', () => {
		expect(() => validateDevice('GL4_103', 'inbound')).toThrow()
		expect(() => buildReaderPayload('GL1_101', [])).toThrow()
		expect(() => buildReaderPayload('GL1_101', [' '])).toThrow()
	})

	it('builds HTTP URLs independently of Windows path rules', () => {
		expect(readerEndpoint('http://localhost:3001/', 'inbound')).toBe(
			'http://localhost:3001/api/rfid/inbound/post-data'
		)
		expect(readerEndpoint('http://10.30.146.60:3001/proxy/', 'outbound')).toBe(
			'http://10.30.146.60:3001/proxy/api/rfid/outbound/post-data'
		)
	})
})

describe('settings boundary', () => {
	it.each(['', ' ', 'a/b', 'a\\b', 'a.b', 'a$bad', 'a\0b'])('rejects invalid database %j', (database) => {
		expect(() => parseSettings({ apiBaseUrl: 'http://localhost:3001', database })).toThrow()
	})

	it.each(['file:///tmp/api', 'http://user:pass@localhost', 'http://localhost/?x=1', 'http://localhost/#a'])(
		'rejects unsafe API URL %s',
		(apiBaseUrl) => {
			expect(() => parseSettings({ apiBaseUrl, database: 'GL4_data_warehouse' })).toThrow()
		}
	)

	it('supports explicit LAN API targets but rejects Mongo host injection', () => {
		expect(parseSettings({ apiBaseUrl: 'http://10.30.146.60:3001/', database: 'GL4_data_warehouse' })).toEqual({
			apiBaseUrl: 'http://10.30.146.60:3001',
			database: 'GL4_data_warehouse'
		})
		expect(() => parseSettings({ apiBaseUrl: 'http://localhost', database: 'test', mongoHost: 'external' })).toThrow()
	})
})
