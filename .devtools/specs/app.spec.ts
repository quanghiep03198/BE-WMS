import path from 'node:path'
import { createApp, type AppDependencies } from '../app'
import { DEFAULT_SETTINGS } from '../config'
import { RestoreError } from '../restore'

function fixture() {
	const deps: AppDependencies = {
		listMos: jest.fn().mockResolvedValue({ yearMonth: '2026-12', mos: ['MO1'] }),
		options: jest.fn().mockResolvedValue({ pairs: [] }),
		sample: jest.fn().mockResolvedValue({ epcs: [], actual: 0 }),
		send: jest.fn().mockResolvedValue({ accepted: true, upstreamStatus: 201, response: { id: 'job' } }),
		transactions: jest.fn().mockResolvedValue({ rows: [], issues: [] }),
		preview: jest.fn().mockResolvedValue({ reversible: false, issues: ['Mismatch'] }),
		restore: jest
			.fn()
			.mockRejectedValue(new RestoreError('SQL failed', 502, 'SI-1', ['preflight', 'mongo'], 'mssql', true))
	}
	const app = createApp(deps, { root: path.resolve(__dirname, '..') })
	return { app, deps }
}
const host = { host: 'localhost:3105' }

it('validates and forwards option requests for the selected status', async () => {
	const { app, deps } = fixture()
	try {
		const { token } = (await app.inject({ url: '/devtool/bootstrap', headers: host })).json()
		const headers = { ...host, 'x-devtool-token': token }
		const payload = { settings: DEFAULT_SETTINGS, flow: 'outbound', moNo: 'MO1', stockStatus: 'recalled' }
		expect((await app.inject({ method: 'POST', url: '/devtool/options', headers, payload })).statusCode).toBe(200)
		expect(deps.options).toHaveBeenCalledWith(DEFAULT_SETTINGS, {
			flow: 'outbound',
			moNo: 'MO1',
			stockStatus: 'recalled'
		})
		expect(
			(
				await app.inject({
					method: 'POST',
					url: '/devtool/options',
					headers,
					payload: { ...payload, stockStatus: 'bad' }
				})
			).statusCode
		).toBe(400)
	} finally {
		await app.close()
	}
})

it('passes the inbound received filter and rejects non-boolean values', async () => {
	const { app, deps } = fixture()
	try {
		const { token } = (await app.inject({ url: '/devtool/bootstrap', headers: host })).json()
		const headers = { ...host, 'x-devtool-token': token }
		const payload = { settings: DEFAULT_SETTINGS, flow: 'inbound', moNo: 'MO1', limit: 10 }
		const good = await app.inject({
			method: 'POST',
			url: '/devtool/sample',
			headers,
			payload: { ...payload, received: true }
		})
		expect(good.statusCode).toBe(200)
		expect(deps.sample).toHaveBeenCalledWith(DEFAULT_SETTINGS, expect.objectContaining({ received: true }))
		const bad = await app.inject({
			method: 'POST',
			url: '/devtool/sample',
			headers,
			payload: { ...payload, received: 'true' }
		})
		expect(bad.statusCode).toBe(400)
	} finally {
		await app.close()
	}
})

it('passes the requested size filter to EPC sampling', async () => {
	const { app, deps } = fixture()
	try {
		const { token } = (await app.inject({ url: '/devtool/bootstrap', headers: host })).json()
		const result = await app.inject({
			method: 'POST',
			url: '/devtool/sample',
			headers: { ...host, 'x-devtool-token': token },
			payload: { settings: DEFAULT_SETTINGS, flow: 'inbound', moNo: 'MO1', limit: 10, sizeNumcode: ' 08.5 ' }
		})
		expect(result.statusCode).toBe(200)
		expect(deps.sample).toHaveBeenCalledWith(
			DEFAULT_SETTINGS,
			expect.objectContaining({ flow: 'inbound', moNo: 'MO1', limit: 10, sizeNumcode: '08.5' })
		)
		const bad = await app.inject({
			method: 'POST',
			url: '/devtool/sample',
			headers: { ...host, 'x-devtool-token': token },
			payload: { settings: DEFAULT_SETTINGS, flow: 'inbound', moNo: 'MO1', limit: 10, sizeNumcode: 8.5 }
		})
		expect(bad.statusCode).toBe(400)
		expect(deps.sample).toHaveBeenCalledTimes(1)
	} finally {
		await app.close()
	}
})

it('bootstraps without credentials and validates route requests before database access', async () => {
	const { app, deps } = fixture()
	try {
		const bootstrap = await app.inject({ url: '/devtool/bootstrap', headers: host })
		expect(bootstrap.statusCode).toBe(200)
		const { token, defaults } = bootstrap.json()
		expect(defaults).toEqual(DEFAULT_SETTINGS)
		const headers = { ...host, 'x-devtool-token': token }
		const good = await app.inject({
			method: 'POST',
			url: '/devtool/mos',
			headers,
			payload: { settings: DEFAULT_SETTINGS }
		})
		expect(good.json()).toEqual({ yearMonth: '2026-12', mos: ['MO1'] })
		const bad = await app.inject({
			method: 'POST',
			url: '/devtool/mos',
			headers,
			payload: { settings: { ...DEFAULT_SETTINGS, database: 'bad/name' } }
		})
		expect(bad.statusCode).toBe(400)
		expect(deps.listMos).toHaveBeenCalledTimes(1)
		const wrongDevice = await app.inject({
			method: 'POST',
			url: '/devtool/send',
			headers,
			payload: {
				settings: DEFAULT_SETTINGS,
				flow: 'inbound',
				deviceKey: 'GL4_103',
				moNo: 'MO1',
				epcs: ['A']
			}
		})
		expect(wrongDevice.statusCode).toBe(400)
		expect(deps.send).not.toHaveBeenCalled()
	} finally {
		await app.close()
	}
})

it.each([
	{ host: 'evil.example:3105' },
	{ ...host, origin: 'https://evil.example' },
	{ ...host, 'sec-fetch-site': 'cross-site' }
])('rejects hostile local access %j', async (headers) => {
	const { app, deps } = fixture()
	try {
		const result = await app.inject({ url: '/devtool/bootstrap', headers })
		expect(result.statusCode).toBe(403)
		expect(deps.listMos).not.toHaveBeenCalled()
	} finally {
		await app.close()
	}
})

it('requires a token and preserves phase-specific partial restore errors', async () => {
	const { app } = fixture()
	try {
		const denied = await app.inject({
			method: 'POST',
			url: '/devtool/mos',
			headers: host,
			payload: { settings: DEFAULT_SETTINGS }
		})
		expect(denied.statusCode).toBe(403)
		const { token } = (await app.inject({ url: '/devtool/bootstrap', headers: host })).json()
		const result = await app.inject({
			method: 'POST',
			url: '/devtool/restore/execute',
			headers: { ...host, 'x-devtool-token': token },
			payload: { settings: DEFAULT_SETTINGS, flow: 'inbound', id: 'SI-1', fingerprint: 'a'.repeat(64) }
		})
		expect(result.statusCode).toBe(502)
		expect(result.json()).toMatchObject({
			message: 'SQL failed',
			completed: ['preflight', 'mongo'],
			failedPhase: 'mssql',
			outcomeUnknown: true
		})
	} finally {
		await app.close()
	}
})

it('serves only allowlisted assets and rejects oversized requests', async () => {
	const { app } = fixture()
	try {
		for (const url of ['/logo.png', '/favicon.ico']) {
			const result = await app.inject({ url, headers: host })
			expect(result.statusCode).toBe(200)
			expect(result.headers['content-type']).toMatch(url.endsWith('png') ? /image\/png/ : /image\/x-icon/)
		}
		for (const url of ['/.env', '/restore.ts', '/%2e%2e/package.json', '/files/../.env']) {
			expect((await app.inject({ url, headers: host })).statusCode).toBe(404)
		}
		const { token } = (await app.inject({ url: '/devtool/bootstrap', headers: host })).json()
		const result = await app.inject({
			method: 'POST',
			url: '/devtool/mos',
			headers: { ...host, 'x-devtool-token': token },
			payload: { settings: DEFAULT_SETTINGS, data: 'x'.repeat(1024 * 1024) }
		})
		expect(result.statusCode).toBe(413)
	} finally {
		await app.close()
	}
})
