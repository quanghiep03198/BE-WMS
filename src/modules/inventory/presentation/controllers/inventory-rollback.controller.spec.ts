import { CACHE_MANAGER } from '@nestjs/cache-manager'
import { ConflictException } from '@nestjs/common'
import { CommandBus, QueryBus } from '@nestjs/cqrs'
import { JwtService } from '@nestjs/jwt'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { I18nContext, I18nService } from 'nestjs-i18n'
import { getLoggerToken, PinoLogger } from 'nestjs-pino'

import { UserRole } from '@modules/user/domain/constants'
import { RollbackCheckoutInventoryAuditCommand } from '../../application/commands/rollback-checkout-inventory-audit/rollback-checkout-inventory-audit.command'
import {
	CheckoutNotAvailableException,
	CheckoutNotRollbackableException,
	ClosureLockExpiredException,
	EarlierInventoryMonthPendingException,
	EarlierRollbackUnresolvedException,
	InventoryNotEligibleForCheckoutException,
	ManualCheckoutRequiresRollbackException,
	NextInventoryMonthCompletedException,
	RollbackNotAvailableException
} from '../../domain/exceptions'
import { DuplicatedCheckoutProcessException } from '../../domain/exceptions/duplicated-checkout-process.exception'
import { InventoryAuditExceptionFilter } from '../filters/inventory-audit.filter'
import { InventoryController } from './inventory.controller'

describe('inventory rollback API', () => {
	let app: NestFastifyApplication
	const execute = jest.fn()
	const logger = { error: jest.fn(), info: jest.fn() }
	const roles: Record<string, UserRole> = {
		manager: UserRole.MANAGER,
		warehouse: UserRole.FG_WAREHOUSE_STAFF,
		admin: UserRole.ADMIN,
		other: UserRole.INDUSTRIAL_ENGINEERING_STAFF
	}

	beforeAll(async () => {
		const module = await Test.createTestingModule({
			controllers: [InventoryController],
			providers: [
				{ provide: CommandBus, useValue: { execute } },
				{ provide: QueryBus, useValue: {} },
				{ provide: I18nService, useValue: { t: (key: string) => key } },
				{ provide: PinoLogger, useValue: logger },
				{ provide: getLoggerToken(InventoryController.name), useValue: logger },
				{ provide: getLoggerToken(InventoryAuditExceptionFilter.name), useValue: logger },
				{ provide: CACHE_MANAGER, useValue: { get: jest.fn().mockResolvedValue('valid') } },
				{
					provide: JwtService,
					useValue: {
						verifyAsync: async (token: string) => {
							if (!roles[token]) throw new Error('Invalid token')
							return { username: token, roles: [roles[token]] }
						}
					}
				}
			]
		}).compile()
		app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
		app.getHttpAdapter()
			.getInstance()
			.addHook('onRequest', async (request) => {
				const token = request.headers.cookie?.match(/(?:^|;\s*)access-token=([^;]+)/)?.[1]
				request.cookies = token ? { 'access-token': token } : {}
			})
		await app.init()
		await app.getHttpAdapter().getInstance().ready()
	})

	beforeEach(() => {
		jest.spyOn(I18nContext, 'current').mockReturnValue({ lang: 'en', t: (key: string) => key } as never)
	})

	afterEach(() => {
		jest.restoreAllMocks()
		execute.mockReset()
	})
	afterAll(async () => app?.close())

	it.each(['manager', 'warehouse', 'admin'])('authorizes %s and dispatches the requested month', async (role) => {
		execute.mockResolvedValue(undefined)
		const response = await app.inject({
			method: 'PUT',
			url: '/inventory/audit/checkout/2026-11/rollback',
			headers: { cookie: `access-token=${role}` }
		})
		expect(response.statusCode).toBe(200)
		expect(execute).toHaveBeenCalledWith(new RollbackCheckoutInventoryAuditCommand('2026-11'))
	})

	it.each([
		['without a token', '', 401],
		['with an invalid token', 'access-token=invalid', 401],
		['with an unauthorized role', 'access-token=other', 403]
	])('rejects requests %s', async (_description, cookieHeader, status) => {
		const response = await app.inject({
			method: 'PUT',
			url: '/inventory/audit/checkout/2026-11/rollback',
			headers: { cookie: cookieHeader }
		})
		expect(response.statusCode).toBe(status)
		expect(execute).not.toHaveBeenCalled()
	})

	it('returns 409 when a checkout or rollback is unavailable', async () => {
		execute.mockRejectedValue(new ConflictException('Another checkout or rollback is in progress'))
		const response = await app.inject({
			method: 'PUT',
			url: '/inventory/audit/checkout/2026-11/rollback',
			headers: { cookie: 'access-token=manager' }
		})
		expect(response.statusCode).toBe(409)
	})

	it('returns a localized conflict for a concurrent checkout or rollback', async () => {
		execute.mockRejectedValue(new DuplicatedCheckoutProcessException())
		const response = await app.inject({
			method: 'PUT',
			url: '/inventory/audit/checkout/2026-11/rollback',
			headers: { cookie: 'access-token=manager' }
		})
		expect(response.statusCode).toBe(409)
		expect(response.json().message).toBe('inventory.exceptions.duplicate_checkout_process')
	})

	it('localizes a checkout that is outside its allowed time', async () => {
		execute.mockRejectedValue(new CheckoutNotAvailableException())
		const response = await app.inject({
			method: 'PUT',
			url: '/inventory/audit/checkout/2026-11/rollback',
			headers: { cookie: 'access-token=manager' }
		})
		expect(response.statusCode).toBe(400)
		expect(response.json().message).toBe('inventory.exceptions.checkout_not_available')
	})

	it.each([
		['rollback_not_available', new RollbackNotAvailableException()],
		['checkout_not_rollbackable', new CheckoutNotRollbackableException()],
		['earlier_rollback_unresolved', new EarlierRollbackUnresolvedException()],
		['manual_checkout_requires_rollback', new ManualCheckoutRequiresRollbackException()],
		['earlier_inventory_month_pending', new EarlierInventoryMonthPendingException()],
		['inventory_not_eligible_for_checkout', new InventoryNotEligibleForCheckoutException()],
		['next_inventory_month_completed', new NextInventoryMonthCompletedException('2026-11', '2026-12')],
		['closure_lock_expired', new ClosureLockExpiredException()]
	])('returns a localized conflict for %s', async (key, error) => {
		execute.mockRejectedValue(error)
		const response = await app.inject({
			method: 'PUT',
			url: '/inventory/audit/checkout/2026-11/rollback',
			headers: { cookie: 'access-token=manager' }
		})
		expect(response.statusCode).toBe(409)
		expect(response.json().message).toBe(`inventory.exceptions.${key}`)
	})
})
