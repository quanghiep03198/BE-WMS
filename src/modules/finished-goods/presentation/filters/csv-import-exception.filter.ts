import { ArgumentsHost, Catch, HttpException } from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'
import { PinoLogger } from 'nestjs-pino'

import { HttpExceptionFilter } from '@common/filters'

@Catch()
export class CsvImportExceptionFilter extends HttpExceptionFilter {
	constructor(
		logger: PinoLogger,
		private readonly adapterHost: HttpAdapterHost
	) {
		super(logger, adapterHost)
	}

	override catch(exception: HttpException | Error, host: ArgumentsHost): void {
		if (exception instanceof HttpException) {
			const response = exception.getResponse()
			if (typeof response === 'object' && response !== null && 'invalidEpcs' in response) {
				const { httpAdapter } = this.adapterHost
				const ctx = host.switchToHttp()
				httpAdapter.reply(
					ctx.getResponse(),
					{
						...response,
						statusCode: exception.getStatus(),
						timestamp: new Date().toISOString(),
						path: httpAdapter.getRequestUrl(ctx.getRequest())
					},
					exception.getStatus()
				)
				return
			}
		}
		super.catch(exception, host)
	}
}
