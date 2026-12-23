import { RequestMethod } from '@nestjs/common'
import { registerAs } from '@nestjs/config'
import { type Params } from 'nestjs-pino'

import { env, stringToBoolean } from '@common/utils'

export const LOGGER_CONFIG_TOKEN = Symbol('logger')

export default registerAs(LOGGER_CONFIG_TOKEN, (): Params => ({
	forRoutes: [{ path: '/{*path}', method: RequestMethod.ALL }],
	pinoHttp: {
		name: 'WMS API',
		autoLogging: {
			ignore: (req) => {
				const url = (req as { originalUrl?: string }).originalUrl ?? req.url ?? ''
				const shouldSuppressMetricsLog = env<boolean>('ENABLE_PROMETHEUS_METRICS_LOGGER', {
					fallbackValue: false,
					serialize: stringToBoolean
				})
				const isMetricsEndpoint = url.split('?')[0] === '/metrics'
				return !shouldSuppressMetricsLog || !isMetricsEndpoint
			}
		},
		customLevels: { audit: 35 }, // * Custom log level cho audit logs
		serializers: {
			req: (req) => ({
				method: req.method,
				path: req.url,
				parameters: req.params,
				queries: req.query,
				headers: req.headers
			}),
			res: (res) => ({ statusCode: res.statusCode })
		},
		redact: ['req.headers.authorization', 'req.headers.cookie'], // ! Không log thông tin nhạy cảm như authorization và cookie
		transport: {
			targets: [
				{
					target: 'pino-pretty',
					level: 'info',
					options: {
						translateTime: 'SYS:yyyy-mm-dd HH:MM:ss.l'
					}
				},
				{
					target: 'pino-pretty',
					level: 'debug',
					options: {
						translateTime: 'SYS:yyyy-mm-dd HH:MM:ss.l',
						destination: 'logs/debug.log',
						colorize: false,
						append: true,
						ignore: 'req,res,context,responseTime,pid,hostname,err'
					}
				},
				{
					target: 'pino-pretty',
					level: 'warn',
					options: {
						translateTime: 'SYS:yyyy-mm-dd HH:MM:ss.l',
						destination: 'logs/error.log',
						colorize: false,
						append: true
					}
				},
				...(env<boolean>('ENABLE_LOKI_LOGGER', { fallbackValue: false, serialize: stringToBoolean })
					? [
							{
								target: 'pino-loki',
								options: {
									host: env<string>('GRAFANA_LOKI_URL'),
									labels: { service_name: 'WMS-API' },
									batching: true,
									translateTime: 'SYS:yyyy-mm-dd HH:MM:ss.l',
									levelMap: {
										10: 'debug',
										20: 'debug',
										30: 'info',
										35: 'info', // audit
										40: 'warning',
										50: 'error',
										60: 'critical'
									}
								}
							}
						]
					: [])
			]
		}
	}
}))
