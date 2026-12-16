import {
	BadRequestException,
	Body,
	Controller,
	Headers,
	HttpStatus,
	Param,
	UnprocessableEntityException
} from '@nestjs/common'
import { CommandBus, QueryBus } from '@nestjs/cqrs'
import { omit } from 'lodash'
import { I18n, I18nContext } from 'nestjs-i18n'

import { CommonRequestHeader } from '@common/constants'
import { HttpMethod, RequestUser, RequireAuthorized, RouteHandler, TRequestUser } from '@common/decorators'
import { ZodValidationPipe } from '@common/pipes'
import { I18nTranslations } from '@generated/i18n.generated'
import { RecallFromStockCommand } from '@modules/finished-goods/application/commands/recall-from-stock/recall-from-stock.command'
import { ResolveIneligibleRestockEpcsCommand } from '@modules/finished-goods/application/commands/resolve-ineligible-restock-epcs/resolve-ineligible-restock-epcs.command'
import { RollbackStockCommandFactory } from '@modules/finished-goods/application/commands/rollback-stock-tx/impl/rollback-stock-tx.command.factory'
import { StockOutCommand } from '@modules/finished-goods/application/commands/stock-out/stock-out.command'
import { GetCurrentTxQueryFactory } from '@modules/finished-goods/application/queries/get-current-tx/get-current-tx.factory'
import { StockFlow } from '@modules/finished-goods/domain/types'
import {
	ResolveIneligibleRestockEpcsDTO,
	resolveIneligibleRestockEpcsValidator,
	StockBalancesDTO,
	stockBalancesValidator
} from '@modules/finished-goods/presentation/dto/inbound.dto'
import { UserRole } from '@modules/user/domain/constants'
import { StockInCommand } from '../../application/commands/stock-in/stock-in.command'
import { UpsertStockOutDTO, upsertStockOutValidator } from '../dto/outbound.dto'
import { StockExceptionFilter } from '../filters/stock-exception.filter'

@Controller('finished-goods')
export class StockController {
	constructor(
		private readonly commandBus: CommandBus,
		private readonly queryBus: QueryBus
	) {}

	@RouteHandler({
		endpoint: 'stock-in',
		method: HttpMethod.PUT,
		statusCode: HttpStatus.CREATED,
		message: 'inoutbound.notification.stock_in_success',
		exceptionFilter: StockExceptionFilter
	})
	@RequireAuthorized(UserRole.MANAGER, UserRole.FG_WAREHOUSE_STAFF)
	async stockIn(
		@RequestUser() user: TRequestUser,
		@Headers(CommonRequestHeader.FACTORY_CODE) factoryCode: string,
		@Body(new ZodValidationPipe(stockBalancesValidator)) payload: StockBalancesDTO
	) {
		await this.commandBus.execute(
			new StockInCommand({
				...payload,
				factory_code_produce: factoryCode,
				username: user.username,
				display_name: user.display_name
			})
		)
	}

	@RouteHandler({
		endpoint: 'stock-out',
		method: HttpMethod.PUT,
		statusCode: HttpStatus.CREATED,
		message: 'inoutbound.notification.stock_out_success',
		exceptionFilter: StockExceptionFilter
	})
	@RequireAuthorized(UserRole.MANAGER, UserRole.FG_WAREHOUSE_STAFF)
	async stockOut(@Body(new ZodValidationPipe(upsertStockOutValidator)) payload: UpsertStockOutDTO) {
		await this.commandBus.execute(new StockOutCommand(payload.po, payload.mo_no, payload.sizes))
	}

	@RouteHandler({
		endpoint: 'recall',
		method: HttpMethod.PUT,
		statusCode: HttpStatus.CREATED,
		message: 'inoutbound.notification.recalled_from_stock',
		exceptionFilter: StockExceptionFilter
	})
	@RequireAuthorized(UserRole.MANAGER, UserRole.FG_WAREHOUSE_STAFF)
	async recallFromStock(
		@Headers(CommonRequestHeader.FACTORY_CODE) factoryCode: string,
		@RequestUser() user: TRequestUser,
		@Body(new ZodValidationPipe(stockBalancesValidator)) payload: StockBalancesDTO
	) {
		await this.commandBus.execute(
			new RecallFromStockCommand({
				...omit(payload, ['assembly_line', 'warehouse', 'storage_location']),
				factory_code_produce: factoryCode,
				username: user.username,
				display_name: user.display_name
			})
		)
	}

	@RouteHandler({
		endpoint: 'resolve-ineligible-restock-epcs',
		method: HttpMethod.PATCH,
		statusCode: HttpStatus.CREATED,
		message: 'inoutbound.notification.recalled_from_stock',
		exceptionFilter: StockExceptionFilter
	})
	@RequireAuthorized(UserRole.MANAGER, UserRole.FG_WAREHOUSE_STAFF)
	public async resolveIneligibleRestockEpcs(
		@Body(new ZodValidationPipe(resolveIneligibleRestockEpcsValidator)) payload: ResolveIneligibleRestockEpcsDTO
	) {
		await this.commandBus.execute(new ResolveIneligibleRestockEpcsCommand(payload.inbound_device_sn, payload.mo_no))
	}

	@RouteHandler({
		endpoint: 'transactions/:stockFlow',
		method: HttpMethod.GET,
		statusCode: HttpStatus.OK,
		message: 'common.ok'
	})
	@RequireAuthorized(UserRole.MANAGER, UserRole.FG_WAREHOUSE_STAFF)
	public async getStockTransaction(@Param('stockFlow') stockFlow: StockFlow) {
		if (stockFlow !== 'inbound' && stockFlow !== 'outbound')
			throw new BadRequestException('Invalid stock transaction type. Must be either "inbound" or "outbound".')

		return await this.queryBus.execute(GetCurrentTxQueryFactory.create(stockFlow))
	}

	@RouteHandler({
		endpoint: 'transactions/:stockFlow/:transactionId',
		method: HttpMethod.DELETE,
		statusCode: HttpStatus.NO_CONTENT,
		message: 'common.ok'
	})
	@RequireAuthorized(UserRole.MANAGER, UserRole.FG_WAREHOUSE_STAFF)
	public async rollbackStockTransaction(
		@Param('stockFlow') stockFlow: StockFlow,
		@Param('transactionId') transactionId: string,
		@I18n() i18n: I18nContext<I18nTranslations>
	) {
		if (stockFlow !== 'inbound' && stockFlow !== 'outbound')
			throw new UnprocessableEntityException(i18n.t('common.unprocessable_entity'))

		await this.commandBus.execute(RollbackStockCommandFactory.create(stockFlow, transactionId))
	}
}
