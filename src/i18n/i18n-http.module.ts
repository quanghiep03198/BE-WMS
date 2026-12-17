import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { HttpAdapterHost } from '@nestjs/core'
import { FastifyInstance } from 'fastify'
import {
	AcceptLanguageResolver,
	HeaderResolver,
	I18nMiddleware,
	I18nModule,
	I18nOptions,
	QueryResolver
} from 'nestjs-i18n'

import { I18N_CONFIG_TOKEN } from '../configs/i18n.config'

@Module({
	imports: [
		I18nModule.forRootAsync({
			inject: [ConfigService],
			useFactory: (configService: ConfigService) => ({
				...configService.getOrThrow<I18nOptions>(I18N_CONFIG_TOKEN),
				disableMiddleware: true
			}),
			resolvers: [
				{ use: QueryResolver, options: ['lng'] },
				new HeaderResolver(['X-Language']),
				AcceptLanguageResolver
			]
		})
	]
})
export class I18nHttpModule implements NestModule {
	constructor(
		private readonly adapterHost: HttpAdapterHost,
		private readonly i18nMiddleware: I18nMiddleware
	) {}

	configure(consumer: MiddlewareConsumer) {
		consumer.apply(this.i18nMiddleware.use.bind(this.i18nMiddleware)).forRoutes({
			path: '/{*path}',
			method: RequestMethod.ALL
		})

		const fastify: FastifyInstance = this.adapterHost.httpAdapter.getInstance()
		fastify.addHook('preHandler', async (request, reply) => {
			const localsReply = reply as typeof reply & { locals?: { i18nLang?: string } }
			const rawRequest = request.raw as typeof request.raw & { i18nLang?: string }
			const locals = (localsReply.locals ??= {})
			if (rawRequest.i18nLang) locals.i18nLang = rawRequest.i18nLang
		})
	}
}
