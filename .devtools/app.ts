import Fastify, { type FastifyInstance } from 'fastify'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import {
	BODY_LIMIT,
	DEFAULT_SETTINGS,
	DevtoolError,
	MONGO_URI,
	parseSettings,
	TEST_MSSQL_HOST,
	type DevtoolSettings
} from './config'
import { RestoreError, type executeRestore, type listTransactions, type previewRestore } from './restore'
import { DEVICES, flowSchema, validateDevice, type StockFlow } from './rfid'
import {
	optionSchema,
	sampleSchema,
	sendSchema,
	UpstreamError,
	type listEpcOptions,
	type listMos,
	type sampleEpcs,
	type sendEpcs
} from './scan'

type ResetRequest = { flow: StockFlow; id: string }
export interface AppDependencies {
	listMos(settings: DevtoolSettings): ReturnType<typeof listMos>
	options(settings: DevtoolSettings, request: z.infer<typeof optionSchema>): ReturnType<typeof listEpcOptions>
	sample(settings: DevtoolSettings, request: z.infer<typeof sampleSchema>): ReturnType<typeof sampleEpcs>
	send: typeof sendEpcs
	transactions(settings: DevtoolSettings, flow: StockFlow): ReturnType<typeof listTransactions>
	preview(settings: DevtoolSettings, request: ResetRequest): ReturnType<typeof previewRestore>
	restore(
		settings: DevtoolSettings,
		request: ResetRequest & { fingerprint: string }
	): ReturnType<typeof executeRestore>
}
const settingsRequest = z.object({ settings: z.unknown() })
const resetRequest = z.object({ flow: flowSchema, id: z.string().min(1) })
const executeRequest = resetRequest.extend({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/) })

export function createApp(deps: AppDependencies, options: { port?: number; root?: string } = {}): FastifyInstance {
	const port = options.port ?? 3105
	const root = options.root ?? path.resolve(__dirname, path.basename(__dirname) === 'dist' ? '..' : '.')
	const app = Fastify({ bodyLimit: BODY_LIMIT, logger: false, requestTimeout: 30000 })
	const token = randomBytes(32).toString('hex')
	const origins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`])
	const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`])
	app.addHook('onRequest', async (request, reply) => {
		reply.header('X-Content-Type-Options', 'nosniff')
		reply.header('Referrer-Policy', 'no-referrer')
		reply.header('Cache-Control', 'no-store')
		reply.header(
			'Content-Security-Policy',
			"default-src 'self'; connect-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
		)
		const origin = request.headers.origin
		const site = request.headers['sec-fetch-site']
		if (
			!hosts.has(request.headers.host || '') ||
			(origin && !origins.has(origin)) ||
			(site && site !== 'same-origin' && site !== 'none')
		)
			throw new DevtoolError('Only same-origin localhost access is allowed', 403)
		if (request.url.split('?')[0].startsWith('/devtool/') && request.url.split('?')[0] !== '/devtool/bootstrap') {
			const supplied = request.headers['x-devtool-token']
			if (
				typeof supplied !== 'string' ||
				Buffer.byteLength(supplied) !== Buffer.byteLength(token) ||
				!timingSafeEqual(Buffer.from(supplied), Buffer.from(token))
			)
				throw new DevtoolError('Missing or invalid devtool session token', 403)
		}
	})
	app.setErrorHandler((error, _request, reply) => {
		if (error instanceof z.ZodError) {
			return reply
				.code(400)
				.send({ message: error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ') })
		}
		if (error instanceof RestoreError)
			return reply.code(error.statusCode).send({
				message: error.message,
				id: error.id,
				completed: error.completed,
				failedPhase: error.failedPhase,
				outcomeUnknown: error.outcomeUnknown
			})
		if (error instanceof UpstreamError)
			return reply.code(error.statusCode).send({
				message: error.message,
				upstreamStatus: error.upstreamStatus,
				response: error.response,
				outcomeUnknown: error.outcomeUnknown
			})
		if (error instanceof DevtoolError) return reply.code(error.statusCode).send({ message: error.message })
		if (
			error instanceof Error &&
			'statusCode' in error &&
			typeof error.statusCode === 'number' &&
			error.statusCode >= 400 &&
			error.statusCode < 500
		)
			return reply.code(error.statusCode).send({ message: error.message })
		console.error('RFID devtool operation failed', error instanceof Error ? error.name : 'Unknown error')
		return reply
			.code(502)
			.send({ message: 'Database or service operation failed. Check local services and server diagnostics.' })
	})
	const assets: Record<string, [string, string]> = {
		'/': ['web/index.html', 'text/html; charset=utf-8'],
		'/styles.css': ['web/styles.css', 'text/css; charset=utf-8'],
		'/app.js': ['web/app.js', 'text/javascript; charset=utf-8'],
		'/logo.png': ['logo.png', 'image/png'],
		'/favicon.ico': ['favicon.ico', 'image/x-icon']
	}
	for (const [url, [relative, contentType]] of Object.entries(assets))
		app.get(url, async (_request, reply) =>
			reply.type(contentType).send(await readFile(path.resolve(root, relative)))
		)
	app.get('/devtool/bootstrap', async () => ({
		token,
		defaults: DEFAULT_SETTINGS,
		devices: DEVICES,
		mongo: MONGO_URI,
		mssqlHost: TEST_MSSQL_HOST
	}))
	const settings = (body: unknown) => parseSettings(settingsRequest.parse(body).settings)
	app.post('/devtool/mos', async (request) => deps.listMos(settings(request.body)))
	app.post('/devtool/options', async (request) =>
		deps.options(settings(request.body), optionSchema.parse(request.body))
	)
	app.post('/devtool/sample', async (request) => deps.sample(settings(request.body), sampleSchema.parse(request.body)))
	app.post('/devtool/send', async (request) => {
		const config = settings(request.body),
			input = sendSchema.parse(request.body)
		const deviceKey = validateDevice(input.deviceKey, input.flow)
		return deps.send({ ...input, settings: config, deviceKey })
	})
	app.post('/devtool/transactions', async (request) =>
		deps.transactions(settings(request.body), z.object({ flow: flowSchema }).parse(request.body).flow)
	)
	app.post('/devtool/restore/preview', async (request) =>
		deps.preview(settings(request.body), resetRequest.parse(request.body))
	)
	app.post('/devtool/restore/execute', async (request) =>
		deps.restore(settings(request.body), executeRequest.parse(request.body))
	)
	return app
}
