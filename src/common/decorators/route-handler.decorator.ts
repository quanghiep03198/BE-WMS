import {
	applyDecorators,
	Delete,
	Get,
	Head,
	HttpCode,
	HttpStatus,
	Options,
	Patch,
	Post,
	Put,
	Type,
	UseFilters,
	UseInterceptors
} from '@nestjs/common'

import { I18nPath } from '@generated/i18n.generated'
import { HttpExceptionFilter } from '../filters/http-exception.filter'
import { TransformInterceptor } from '../interceptors/transform.interceptor'
import { PluralI18nPath, ResponseMessage } from './response-message.decorator'

export enum HttpMethod {
	GET = 'GET',
	POST = 'POST',
	PUT = 'PUT',
	PATCH = 'PATCH',
	DELETE = 'DELETE',
	OPTIONS = 'OPTIONS',
	HEAD = 'HEAD'
}

interface ApiOptions {
	endpoint?: string
	method: HttpMethod
	statusCode?: HttpStatus
	message?: (I18nPath & string) | PluralI18nPath
	exceptionFilter?: Type<import('@nestjs/common').ExceptionFilter>
}

/**
 * @description Decorator that marks a method as an API endpoint.
 * @param {ApiOptions} options.endpoint  - The endpoint of the API. Default is inherited from controller.
 * @param {HttpMethod} options.method  - HTTP request method.
 * @param {HttpStatus} options.statusCode  - HTTP response status code. Default is 200.
 * @param {string | I18nPath} options.message  - Response message. Default is 'common.ok'.
 */
export const RouteHandler = (options: ApiOptions) => {
	const {
		endpoint = '',
		method,
		statusCode = HttpStatus.OK,
		message = 'common.ok',
		exceptionFilter = HttpExceptionFilter
	} = options

	const HttpRequest = (route: string) => {
		switch (method) {
			case HttpMethod.GET:
				return Get(route)
			case HttpMethod.POST:
				return Post(route)
			case HttpMethod.PUT:
				return Put(route)
			case HttpMethod.PATCH:
				return Patch(route)
			case HttpMethod.DELETE:
				return Delete(route)
			case HttpMethod.OPTIONS:
				return Options(route)
			case HttpMethod.HEAD:
				return Head(route)
		}
	}

	return applyDecorators(
		HttpRequest(endpoint),
		UseFilters(exceptionFilter),
		UseInterceptors(TransformInterceptor),
		HttpCode(statusCode),
		ResponseMessage(message)
	)
}
