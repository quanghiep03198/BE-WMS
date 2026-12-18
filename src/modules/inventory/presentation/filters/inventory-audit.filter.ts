import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'
import { TokenExpiredError } from '@nestjs/jwt'
import { I18nContext } from 'nestjs-i18n'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import { ResponseBody } from '@common/helpers'
import { I18nTranslations } from '@generated/i18n.generated'
import {
	AlreadyCheckedOutException,
	CheckoutNotRollbackableException,
	CheckoutTimeNotElapsedException,
	ClosureLockExpiredException,
	EarlierInventoryMonthPendingException,
	EarlierRollbackUnresolvedException,
	InventoryNotEligibleForCheckoutException,
	ManualCheckoutRequiresRollbackException,
	NextInventoryMonthCompletedException,
	RollbackNotAvailableException,
	SupplementalQtyExcessException
} from '@modules/inventory/domain/exceptions'
import { CheckoutNotAvailableException } from '@modules/inventory/domain/exceptions/checkout-not-available.exception'
import { DuplicatedCheckoutProcessException } from '@modules/inventory/domain/exceptions/duplicated-checkout-process.exception'

@Catch()
export class InventoryAuditExceptionFilter implements ExceptionFilter {
	constructor(
		@InjectPinoLogger(InventoryAuditExceptionFilter.name)
		private readonly logger: PinoLogger,
		private readonly httpAdapterHost: HttpAdapterHost
	) {}

	catch(exception: unknown, host: ArgumentsHost) {
		const { httpAdapter } = this.httpAdapterHost

		const i18n = I18nContext.current<I18nTranslations>(host)

		const ctx = host.switchToHttp()

		const response = {
			message: exception instanceof Error ? exception.message : 'Internal server error',
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			stack: exception instanceof Error ? exception.stack : undefined,
			cause: exception instanceof Error ? (exception as Error & { cause?: unknown }).cause : undefined,
			path: httpAdapter.getRequestUrl(ctx.getRequest()),
			timestamp: new Date().toISOString()
		}

		switch (true) {
			case exception instanceof HttpException: {
				response.message = exception.message
				response.statusCode = exception.getStatus()
				response.cause = exception.cause
				break
			}
			case exception instanceof CheckoutTimeNotElapsedException: {
				response.message = i18n.t('inventory.exceptions.time_not_elapsed', { lang: i18n.lang })
				response.statusCode = HttpStatus.BAD_REQUEST
				response.cause = exception.cause
				break
			}
			case exception instanceof CheckoutNotAvailableException: {
				response.message = i18n.t('inventory.exceptions.checkout_not_available', { lang: i18n.lang })
				response.statusCode = HttpStatus.BAD_REQUEST
				response.cause = exception.cause
				break
			}
			case exception instanceof AlreadyCheckedOutException: {
				response.message = i18n.t('inventory.exceptions.already_checkout', { lang: i18n.lang })
				response.statusCode = HttpStatus.CONFLICT
				response.cause = exception.cause
				break
			}
			case exception instanceof DuplicatedCheckoutProcessException: {
				response.message = i18n.t('inventory.exceptions.duplicate_checkout_process', { lang: i18n.lang })
				response.statusCode = HttpStatus.CONFLICT
				response.cause = exception.cause
				break
			}
			case exception instanceof RollbackNotAvailableException: {
				response.message = i18n.t('inventory.exceptions.rollback_not_available', { lang: i18n.lang })
				response.statusCode = HttpStatus.CONFLICT
				response.cause = exception.cause
				break
			}
			case exception instanceof CheckoutNotRollbackableException: {
				response.message = i18n.t('inventory.exceptions.checkout_not_rollbackable', { lang: i18n.lang })
				response.statusCode = HttpStatus.CONFLICT
				response.cause = exception.cause
				break
			}
			case exception instanceof EarlierRollbackUnresolvedException: {
				response.message = i18n.t('inventory.exceptions.earlier_rollback_unresolved', { lang: i18n.lang })
				response.statusCode = HttpStatus.CONFLICT
				response.cause = exception.cause
				break
			}
			case exception instanceof ManualCheckoutRequiresRollbackException: {
				response.message = i18n.t('inventory.exceptions.manual_checkout_requires_rollback', { lang: i18n.lang })
				response.statusCode = HttpStatus.CONFLICT
				response.cause = exception.cause
				break
			}
			case exception instanceof EarlierInventoryMonthPendingException: {
				response.message = i18n.t('inventory.exceptions.earlier_inventory_month_pending', { lang: i18n.lang })
				response.statusCode = HttpStatus.CONFLICT
				response.cause = exception.cause
				break
			}
			case exception instanceof InventoryNotEligibleForCheckoutException: {
				response.message = i18n.t('inventory.exceptions.inventory_not_eligible_for_checkout', { lang: i18n.lang })
				response.statusCode = HttpStatus.CONFLICT
				response.cause = exception.cause
				break
			}
			case exception instanceof NextInventoryMonthCompletedException: {
				response.message = i18n.t('inventory.exceptions.next_inventory_month_completed', {
					lang: i18n.lang,
					args: { month: exception.month, nextMonth: exception.nextMonth }
				})
				response.statusCode = HttpStatus.CONFLICT
				break
			}
			case exception instanceof ClosureLockExpiredException: {
				response.message = i18n.t('inventory.exceptions.closure_lock_expired', { lang: i18n.lang })
				response.statusCode = HttpStatus.CONFLICT
				break
			}
			case exception instanceof SupplementalQtyExcessException: {
				response.message = i18n.t('inventory.exceptions.supplemental_qty_excess', { lang: i18n.lang })
				response.statusCode = HttpStatus.BAD_REQUEST
				response.cause = exception.cause
				break
			}
			case exception instanceof TokenExpiredError: {
				response.message = i18n.t('common.unauthorized', { lang: i18n.lang })
				response.statusCode = HttpStatus.UNAUTHORIZED
				response.cause = exception.cause
				break
			}
			default:
				break
		}

		const responseBody = new ResponseBody(response)

		if (response.statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
			this.logger.error({ exception, responseBody }, 'Inventory audit exception occurred')
		}

		httpAdapter.reply(ctx.getResponse(), responseBody, response.statusCode)
	}
}
