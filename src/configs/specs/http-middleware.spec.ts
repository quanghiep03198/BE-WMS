import {
	CanActivate,
	Controller,
	ExecutionContext,
	Get,
	Logger,
	Post,
	Req,
	RequestMethod,
	Res,
	UseGuards
} from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { I18nContext } from 'nestjs-i18n'
import { LoggerModule } from 'nestjs-pino'
import { join } from 'node:path'

import { I18nHttpModule } from '../../i18n/i18n-http.module'
import loggerConfig from '../logger.config'

@UseGuards(
	class implements CanActivate {
		canActivate(context: ExecutionContext) {
			const request = context.switchToHttp().getRequest()
			request.middlewareState = {
				language: I18nContext.current()?.lang,
				hasLogger: !!request.raw.log
			}
			return true
		}
	}
)
@Controller()
class TestController {
	@Get(['/', 'nested/route', 'files/:id'])
	getState(
		@Req() request: { middlewareState: Record<string, unknown> },
		@Res({ passthrough: true }) reply: { locals?: { i18nLang?: string } }
	) {
		return { ...request.middlewareState, localsLanguage: reply.locals?.i18nLang }
	}

	@Post('uploads/images')
	postState(
		@Req() request: { middlewareState: Record<string, unknown> },
		@Res({ passthrough: true }) reply: { locals?: { i18nLang?: string } }
	) {
		return this.getState(request, reply)
	}
}

describe('HTTP middleware registration', () => {
	let app: NestFastifyApplication
	let warn: jest.SpyInstance

	beforeAll(async () => {
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation()
		const module = await Test.createTestingModule({
			imports: [
				ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
				LoggerModule.forRoot({ ...loggerConfig(), pinoHttp: { enabled: false } }),
				I18nHttpModule
			],
			controllers: [TestController]
		})
			.overrideProvider(ConfigService)
			.useValue({
				getOrThrow: () => ({
					fallbackLanguage: 'en',
					loaderOptions: { path: join(process.cwd(), 'src', 'i18n'), watch: false }
				})
			})
			.compile()
		app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
		app.setGlobalPrefix('/api', {
			exclude: [
				{ path: '/', method: RequestMethod.GET },
				{ path: '/files/:id', method: RequestMethod.GET },
				{ path: '/uploads/images', method: RequestMethod.POST }
			]
		})
		await app.init()
		await app.getHttpAdapter().getInstance().ready()
	})

	afterAll(async () => {
		await app?.close()
		warn.mockRestore()
	})

	it('registers middleware without legacy route warnings', () => {
		const warnings = warn.mock.calls.filter(([message]) => String(message).includes('Unsupported route path'))
		expect(warnings).toEqual([])
	})

	it.each([
		['GET', '/', undefined],
		['GET', '/api/nested/route', 'vi'],
		['GET', '/files/123', 'vi'],
		['POST', '/uploads/images', 'vi']
	] as const)('preserves middleware context for %s %s', async (method, url, guardLanguage) => {
		const response = await app.inject({ method, url, headers: { 'accept-language': 'vi' } })
		expect(response.statusCode).toBe(method === 'POST' ? 201 : 200)
		expect(response.json()).toEqual({
			...(guardLanguage && { language: guardLanguage }),
			hasLogger: true,
			localsLanguage: 'vi'
		})
	})
})
