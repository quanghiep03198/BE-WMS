import { CommonRequestHeader } from '@common/constants'
import { HttpMethod, RequireAuthorized, RouteHandler } from '@common/decorators'
import { ZodValidationPipe } from '@common/pipes'
import {
	ExchangeOrderDTO,
	exchangeOrderValidator,
	UpsertEpcInformationDTO,
	upsertEpcInformationSchema
} from '@modules/finished-goods/presentation/dto/inbound.dto'
import { UserRole } from '@modules/user/domain/constants'
import { Body, Controller, Headers, HttpStatus } from '@nestjs/common'
import { CommandBus } from '@nestjs/cqrs'
import { ExchangeMoRmCommand } from '../../application/commands/exchange-mo/impl/exchange-mo-rm.command'
import { UpsertEpcsMatchCommand } from '../../application/commands/upsert-epcs-match/upsert-epcs-match.command'
import { MoExchageExceptionFilter } from '../filters/mo-exchange.filter'
import { FinishedGoodsGateway } from '../gateways/finished-goods.gateway'

@Controller('finished-goods')
export class MoExchangeController {
	constructor(
		private readonly commandBus: CommandBus,
		private readonly finishedGoodsGateway: FinishedGoodsGateway
	) {}

	@RouteHandler({
		endpoint: 'exchange-manufacturing-order',
		method: HttpMethod.PATCH,
		statusCode: HttpStatus.CREATED,
		message: 'common.updated',
		exceptionFilter: MoExchageExceptionFilter
	})
	@RequireAuthorized(UserRole.MANAGER, UserRole.FG_WAREHOUSE_STAFF)
	async exchangeEpc(
		@Headers(CommonRequestHeader.RFID_READER_ID) deviceSerialNumber: string,
		@Body(new ZodValidationPipe(exchangeOrderValidator)) payload: ExchangeOrderDTO
	) {
		await this.commandBus.execute(
			new ExchangeMoRmCommand(deviceSerialNumber, payload.mo_no.split(','), payload.mo_no_actual)
		)
	}

	@RouteHandler({
		endpoint: 'upsert-epcs-match',
		method: HttpMethod.PUT,
		statusCode: HttpStatus.CREATED,
		message: 'common.updated',
		exceptionFilter: MoExchageExceptionFilter
	})
	@RequireAuthorized(UserRole.MANAGER, UserRole.FG_WAREHOUSE_STAFF)
	async upsertEpcInformation(
		@Headers(CommonRequestHeader.RFID_READER_ID) deviceSerialNumber: string,
		@Body(new ZodValidationPipe(upsertEpcInformationSchema)) payload: UpsertEpcInformationDTO
	) {
		await this.commandBus.execute(
			new UpsertEpcsMatchCommand(
				deviceSerialNumber,
				payload.mo_no,
				payload.mo_no_actual,
				payload.previous_status,
				payload.size_numcode,
				payload.quantity
				// payload.mo_noseq,
			)
		)
	}
}
