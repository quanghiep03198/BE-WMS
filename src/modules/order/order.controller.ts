import { Controller, DefaultValuePipe, Inject, Param, ParseBoolPipe, Query } from '@nestjs/common'

import { HttpMethod, RequireAuthorized, RouteHandler } from '@common/decorators'
import { UserRole } from '@modules/user/domain/constants'
import { ORDER_REPOSITORY } from './order.constant'
import { IOrderRepository } from './order.repository.interface'

@Controller('order')
export class OrderController {
	constructor(@Inject(ORDER_REPOSITORY) private readonly orderRepository: IOrderRepository) {}

	@RouteHandler({
		endpoint: '/manufacturing-order/search',
		method: HttpMethod.GET
	})
	@RequireAuthorized(
		UserRole.MANAGER,
		UserRole.FG_WAREHOUSE_STAFF,
		UserRole.DG_WAREHOUSE_STAFF,
		UserRole.INDUSTRIAL_ENGINEERING_STAFF
	)
	async searchManufacturingOrder(
		@Query('mo_no:eq') targetMo: Nullish<string>,
		@Query('size_numcode:eq') sizeNumber: Nullish<string>,
		@Query('q', new DefaultValuePipe('')) searchTerm: string
	) {
		if (typeof targetMo === 'string' && typeof sizeNumber === 'string')
			return await this.orderRepository.searchSimilarSpecsManufacturingOrder(targetMo, sizeNumber, searchTerm)

		return await this.orderRepository.searchManufacturingOrder(searchTerm)
	}

	@RouteHandler({
		endpoint: '/purchase-order/search',
		method: HttpMethod.GET
	})
	@RequireAuthorized(
		UserRole.MANAGER,
		UserRole.FG_WAREHOUSE_STAFF,
		UserRole.DG_WAREHOUSE_STAFF,
		UserRole.IE_STAFF,
		UserRole.INDUSTRIAL_ENGINEERING_STAFF
	)
	async searchPurchaseOrder(
		@Query('q') searchTerm: string,
		@Query('filter_all_brands', new DefaultValuePipe(false), ParseBoolPipe) shouldFilterAllBrands?: boolean
	) {
		return await this.orderRepository.searchPurchaseOrder(searchTerm, shouldFilterAllBrands)
	}

	@RouteHandler({
		endpoint: '/purchase-order/:purchaseOrder',
		method: HttpMethod.GET
	})
	@RequireAuthorized(
		UserRole.MANAGER,
		UserRole.FG_WAREHOUSE_STAFF,
		UserRole.DG_WAREHOUSE_STAFF,
		UserRole.IE_STAFF,
		UserRole.INDUSTRIAL_ENGINEERING_STAFF
	)
	async getPurchaseOrderSizeRun(@Param('purchaseOrder') po: string) {
		return await this.orderRepository.getOnePurchaseOrder(po)
	}

	/**
	 * @description Retrieves a manufacturing order in the application's database (MongoDB)
	 * @param mo
	 */
	@RouteHandler({
		endpoint: '/manufacturing-order/:mo',
		method: HttpMethod.GET
	})
	@RequireAuthorized(
		UserRole.MANAGER,
		UserRole.FG_WAREHOUSE_STAFF,
		UserRole.DG_WAREHOUSE_STAFF,
		UserRole.INDUSTRIAL_ENGINEERING_STAFF
	)
	async getOneManufacturingOrder(@Param('mo') mo: string) {
		return await this.orderRepository.getOneManufacturingOrder(mo)
	}

	/**
	 * @description Retrieves a manufacturing order in MSSQL
	 * @param mo
	 */
	@RouteHandler({
		endpoint: '/manufacturing-order/raw/:mo',
		method: HttpMethod.GET
	})
	@RequireAuthorized(
		UserRole.MANAGER,
		UserRole.FG_WAREHOUSE_STAFF,
		UserRole.DG_WAREHOUSE_STAFF,
		UserRole.INDUSTRIAL_ENGINEERING_STAFF
	)
	async getOneRawManufacturingOrder(@Param('mo') mo: string) {
		return await this.orderRepository.getOneRawManufacturingOrder(mo)
	}
}
