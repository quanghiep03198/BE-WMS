import { I18nContext } from 'nestjs-i18n'

import { ExcessInboundOrderException } from '@modules/finished-goods/domain/exceptions/excess-order.exception'
import { MoExchageExceptionFilter } from './mo-exchange.filter'

describe('MoExchageExceptionFilter', () => {
	afterEach(() => jest.restoreAllMocks())

	it('returns the inbound limit error as a client error with its details', () => {
		const context: I18nContext = Reflect.construct(I18nContext, ['en', { translate: (key: string) => key }, {}])
		jest.spyOn(I18nContext, 'current').mockReturnValue(context)
		const reply = jest.fn()
		const filter: MoExchageExceptionFilter = Reflect.construct(MoExchageExceptionFilter, [
			{ error: jest.fn() },
			{ httpAdapter: { getRequestUrl: () => '/exchange', reply } }
		])
		const cause = [{ size_numcode: '8', missing_qty: -1 }]
		filter.catch(new ExcessInboundOrderException('', { cause }), {
			switchToHttp: () => ({ getRequest: () => ({}), getResponse: () => ({}) })
		} as Parameters<typeof filter.catch>[1])

		expect(reply).toHaveBeenCalledWith(
			{},
			expect.objectContaining({ statusCode: 400, message: 'inoutbound.notification.over_inbound_limit', cause }),
			400
		)
	})
})
