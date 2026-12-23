import 'dotenv/config'

import { RequestMethod, VersioningType } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { Logger } from 'nestjs-pino'

import { AppModule } from './app.module'
import { env } from './common/utils'

// import './instrument'

declare const module: any

async function bootstrap() {
	try {
		const isProduction = env<RuntimeEnvironment>('NODE_ENV') === 'production'

		const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
			bufferLogs: true
		})

		const configService = app.get(ConfigService)
		const logger = app.get(Logger)
		app.setGlobalPrefix('/api', {
			exclude: [
				{ path: '/', method: RequestMethod.GET },
				{ path: '/files/:id', method: RequestMethod.GET },
				{ path: '/uploads/images', method: RequestMethod.POST },
				{ path: '/metrics', method: RequestMethod.GET }
			]
		})

		const corsOrigins = configService.get<string>('CORS_ORIGINS', '').split(',')

		app.enableVersioning({ type: VersioningType.HEADER, header: 'X-Api-Version' })
		app.useLogger(isProduction ? false : logger)
		app.enableCors({
			origin: corsOrigins,
			methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
			preflightContinue: true,
			credentials: true
		})

		await app.register(import('@fastify/multipart'), {
			limits: { files: 500, fieldSize: 1024 * 1024, fileSize: 10 * 1024 * 1024 }
		})
		await app.register(import('@fastify/helmet'), {
			global: true,
			crossOriginResourcePolicy: { policy: 'cross-origin' }
		})
		await app.register(import('@fastify/compress'), {
			global: true,
			encodings: ['br', 'gzip', 'deflate'],
			threshold: 10 * 1024
		})
		await app.register(import('@fastify/cookie'), { secret: configService.get<string>('COOKIE_SECRET') })

		await app.listen(+configService.get('PORT'), configService.get('HOST'), async () => {
			const url = await app.getUrl()
			logger.log(`Server listening at ${url}`)
		})

		if (module.hot) {
			module.hot.accept()
			module.hot.dispose(async () => {
				// * Clear prom-client's default registry to avoid duplicate metric registration on HMR reload
				const { register } = await import('prom-client')
				register.clear()
				await app.close()
			})
		}
	} catch (error) {
		console.error(error)
	}
}

bootstrap()
