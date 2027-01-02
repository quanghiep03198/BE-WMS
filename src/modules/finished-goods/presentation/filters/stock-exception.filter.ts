import {
	ArgumentsHost,
	Catch,
	ExceptionFilter,
	HttpStatus,
	UnauthorizedException,
	UnprocessableEntityException
} from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'
import { JsonWebTokenError, TokenExpiredError } from '@nestjs/jwt'
import { I18nContext } from 'nestjs-i18n'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import { IResponseBody } from '@common/helpers'
import { I18nTranslations } from '@generated/i18n.generated'
import {
	NoEligibleInStockEpcException,
	NoEligibleRecallEpcException,
	NoEligibleStockOutEpcException
} from '@modules/finished-goods/application/exceptions/no-eligible-stock-move-epc.exception'
import { NoManfacturingOrderLedgerUpdatedException } from '@modules/finished-goods/application/exceptions/no-manufacturing-order-ledger-updated.exception'
import { NoStockTransactionRolledbackException } from '@modules/finished-goods/application/exceptions/no-stock-transaction-rolledback.exception'
import { UpdateFinishedGoodsEpcsConflictException } from '@modules/finished-goods/application/exceptions/update-finished-goods-epcs-conflict.exception'
import {
	ExcessInboundOrderException,
	ExcessOutboundOrderException
} from '@modules/finished-goods/domain/exceptions/excess-order.exception'
import { InsufficientInventoryException } from '@modules/finished-goods/domain/exceptions/insufficient-inventory.exception'
import { StockTransactionNotRollbackableException } from '@modules/finished-goods/domain/exceptions/stock-transaction-not-rollbackable.exception'

@Catch()
export class StockExceptionFilter implements ExceptionFilter {
	constructor(
		private readonly httpAdapterHost: HttpAdapterHost,
		@InjectPinoLogger(StockExceptionFilter.name)
		private readonly logger: PinoLogger
	) {}

	catch(exception: unknown, host: ArgumentsHost) {
		const { httpAdapter } = this.httpAdapterHost
		const ctx = host.switchToHttp()
		const i18n = I18nContext.current<I18nTranslations>(host)

		let message: string = i18n.t('common.internal_server_error', { lang: i18n.lang }),
			statusCode: HttpStatus = HttpStatus.INTERNAL_SERVER_ERROR,
			cause: unknown = undefined,
			stack: string | undefined = undefined

		switch (true) {
			case exception instanceof UnprocessableEntityException: {
				message = i18n.t('common.unprocessable_entity', { lang: i18n.lang })
				statusCode = HttpStatus.UNPROCESSABLE_ENTITY
				cause = exception.cause
				break
			}
			case exception instanceof ExcessInboundOrderException: {
				message = i18n.t('inoutbound.notification.over_inbound_limit', { lang: i18n.lang })
				statusCode = HttpStatus.BAD_REQUEST
				cause = exception.cause
				break
			}
			case exception instanceof ExcessOutboundOrderException: {
				message = i18n.t('inoutbound.notification.over_outbound_limit', { lang: i18n.lang })
				statusCode = HttpStatus.BAD_REQUEST
				cause = exception.cause
				stack = exception.stack
				break
			}
			case exception instanceof InsufficientInventoryException: {
				message = i18n.t('inoutbound.notification.insufficient_inventory', { lang: i18n.lang })
				statusCode = HttpStatus.BAD_REQUEST
				cause = exception.cause
				break
			}
			case exception instanceof NoEligibleInStockEpcException: {
				message = i18n.t('inoutbound.notification.no_eligible_stockin_epc', { lang: i18n.lang })
				statusCode = HttpStatus.BAD_REQUEST
				cause = exception.cause
				break
			}
			case exception instanceof NoEligibleRecallEpcException: {
				message = i18n.t('inoutbound.notification.no_eligible_recall_epc', { lang: i18n.lang })
				statusCode = HttpStatus.BAD_REQUEST
				cause = exception.cause
				break
			}
			case exception instanceof NoEligibleStockOutEpcException: {
				message = i18n.t('inoutbound.notification.no_eligible_stockout_epc', { lang: i18n.lang })
				statusCode = HttpStatus.BAD_REQUEST
				cause = exception.cause
				break
			}
			case exception instanceof StockTransactionNotRollbackableException ||
				exception instanceof NoStockTransactionRolledbackException: {
				message = i18n.t('inoutbound.notification.stock_transaction_not_rollbackable', { lang: i18n.lang })
				statusCode = HttpStatus.UNPROCESSABLE_ENTITY
				cause = exception.cause
				break
			}
			case exception instanceof UnauthorizedException ||
				exception instanceof TokenExpiredError ||
				exception instanceof JsonWebTokenError: {
				message = i18n.t('common.unauthorized', { lang: i18n.lang })
				statusCode = HttpStatus.UNAUTHORIZED
				cause = exception.cause
				break
			}
			case exception instanceof NoManfacturingOrderLedgerUpdatedException: {
				message = i18n.t('inoutbound.notification.update_manufacturing_order_ledger_failed', { lang: i18n.lang })
				statusCode = HttpStatus.UNPROCESSABLE_ENTITY
				cause = exception.cause
				break
			}
			case exception instanceof UpdateFinishedGoodsEpcsConflictException: {
				message = i18n.t('inoutbound.notification.no_finished_goods_epc_updated', { lang: i18n.lang })
				statusCode = HttpStatus.UNPROCESSABLE_ENTITY
				cause = exception.cause
				break
			}
			default:
				break
		}

		const responseBody: IResponseBody = {
			message,
			statusCode,
			stack,
			cause,
			timestamp: new Date().toISOString(),
			path: httpAdapter.getRequestUrl(ctx.getRequest())
		}

		if (statusCode === HttpStatus.INTERNAL_SERVER_ERROR) this.logger.error(exception)

		httpAdapter.reply(ctx.getResponse(), responseBody, statusCode)
	}
}
