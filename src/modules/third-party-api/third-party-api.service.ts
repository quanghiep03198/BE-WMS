import { HttpService } from '@nestjs/axios'
import { Inject, Injectable, NotFoundException } from '@nestjs/common'
import { AxiosRequestConfig } from 'axios'
import { format } from 'date-fns'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'

import { generateShortId } from '@common/utils/short-id.util'
import {
	FINISHED_GOODS_AUDIT_REPOSITORY,
	IFinishedGoodsAuditRepository
} from '@modules/finished-goods/application/ports/finished-goods-audit.repository.port'
import { UpsertEpcsMatchData } from '@modules/finished-goods/domain/types'
import { SizeNumber } from '@modules/finished-goods/domain/value-objects/size-number.vo'
import { ORDER_REPOSITORY } from '@modules/order/order.constant'
import { IOrderRepository } from '@modules/order/order.repository.interface'
import { ThirdPartyApiResponseData } from './interfaces/third-party-api.interface'

@Injectable()
export class ThirdPartyApiService {
	constructor(
		@InjectPinoLogger(ThirdPartyApiService.name)
		private readonly logger: PinoLogger,
		@Inject(ORDER_REPOSITORY) private readonly orderRepository: IOrderRepository,
		@Inject(FINISHED_GOODS_AUDIT_REPOSITORY)
		private readonly finishedGoodsAuditRepository: IFinishedGoodsAuditRepository,
		private readonly httpService: HttpService
	) {}

	public async fetchOneEpc({
		headers,
		param
	}: {
		headers: AxiosRequestConfig['headers']
		param: string
	}): Promise<ThirdPartyApiResponseData> {
		try {
			return await this.httpService.axiosRef.get<void, ThirdPartyApiResponseData>(`/epc/${param}`, {
				headers
			})
		} catch (error) {
			this.logger.error(error)
		}
	}

	public async getEpcByCommandNumber({ headers, params }: AxiosRequestConfig) {
		return await this.httpService.axiosRef.get<void, ThirdPartyApiResponseData[]>('/epcs', {
			headers,
			params
		})
	}

	public async upsertByCommandNumber(accessToken: string, commandNumber: string) {
		const data = await this.getEpcByCommandNumber({
			headers: { ['Authorization']: `Bearer ${accessToken}` },
			params: { commandNumber: commandNumber }
		})

		if (!Array.isArray(data) || data.length === 0) {
			throw new NotFoundException('No data fetched from the customer')
		}

		const manufacturingOrders = await this.orderRepository.getOneRawManufacturingOrder(commandNumber.slice(0, 9))

		if (!manufacturingOrders) {
			throw new NotFoundException(`Order information could not be found`)
		}

		const syncId = generateShortId()

		const sourceData: UpsertEpcsMatchData = data.map((item) => {
			const uniqSizeNumbers = item.sizeNumber.split('/').map((size) => size.trim())

			const sizeNumber = manufacturingOrders.sizes.find((size) => {
				return uniqSizeNumbers.some((uniqSizeNumber) =>
					new SizeNumber(size.size_numcode).isEqual(new SizeNumber(uniqSizeNumber))
				)
			})?.size_numcode

			const sizeQuantity =
				manufacturingOrders.sizes.find((size) => {
					if (!sizeNumber) return false
					return new SizeNumber(sizeNumber).isEqual(new SizeNumber(size.size_numcode))
				})?.size_qty ?? 1

			return {
				...manufacturingOrders,
				epc: item.epc,
				sync_id: syncId,
				cust_shoestyle: manufacturingOrders.cust_shoes_style?.replace('/', '\/'),
				size_numcode: new SizeNumber(sizeNumber).normalize('padleft'),
				size_qty: sizeQuantity,
				remark: ''
			}
		})

		await this.finishedGoodsAuditRepository.upsertEpcsMatch(sourceData)
	}

	public async upsertByEpc(accessToken: string, epc: string) {
		const data = await this.fetchOneEpc({
			headers: { ['Authorization']: `Bearer ${accessToken}` },
			param: epc
		})

		if (!data) throw new NotFoundException('No data fetched from the customer')

		const manufacturingOrder = await this.orderRepository.getOneRawManufacturingOrder(data.commandNumber)

		if (!manufacturingOrder) {
			throw new NotFoundException(`Order information could not be found`)
		}

		const currentTimestamp = format(new Date(), 'yyyy-MM-dd HH:mm:ss')

		const uniqSizeNumbers = data.sizeNumber.split('/').map((size) => size.trim())

		const sizeNumber = manufacturingOrder.sizes.find((size) => {
			return uniqSizeNumbers.some((uniqSizeNumber) =>
				new SizeNumber(size.size_numcode).isEqual(new SizeNumber(uniqSizeNumber))
			)
		})?.size_numcode

		const sizeQuantity =
			manufacturingOrder.sizes.find((size) => {
				if (!sizeNumber) return false
				return new SizeNumber(sizeNumber).isEqual(new SizeNumber(size.size_numcode))
			})?.size_qty ?? 1

		const syncId = generateShortId()

		const upsertPayload: UpsertEpcsMatchData[number] = {
			...manufacturingOrder,
			epc: data.epc,
			cust_shoes_style: manufacturingOrder.cust_shoes_style?.replace('/', '\/'),
			size_numcode: new SizeNumber(sizeNumber).normalize('padleft'),
			size_qty: sizeQuantity,
			sync_id: syncId,
			remark: `[${currentTimestamp}] Info: Synchronized from Deckers API with command number "${data.commandNumber}"`
		}

		await this.finishedGoodsAuditRepository.upsertEpcsMatch([upsertPayload])
	}
}
