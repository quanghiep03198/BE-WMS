import { CqrsModule, EventBus } from '@nestjs/cqrs'
import { Test, TestingModule } from '@nestjs/testing'

import { CheckedOutInventoryEvent } from '@modules/inventory/domain/events/checked-out-inventory/checked-out-inventory.event'
import { InventoryClosureService } from '../../services/inventory-closure.service'
import { CheckoutInventoryAuditCommand } from './checkout-inventory-audit.command'
import { CheckoutInventoryAuditHandler } from './checkout-inventory-audit.handler'

describe('checkout inventory audit handler', () => {
	const month = '2026-11'
	const checkoutManualInventoryAudit = jest.fn()
	let module: TestingModule
	let handler: CheckoutInventoryAuditHandler
	let events: CheckedOutInventoryEvent[]
	let unsubscribe: () => void

	beforeEach(async () => {
		jest.useFakeTimers().setSystemTime(new Date(2026, 11, 2, 12))
		checkoutManualInventoryAudit.mockReset()
		module = await Test.createTestingModule({
			imports: [CqrsModule],
			providers: [
				CheckoutInventoryAuditHandler,
				{ provide: InventoryClosureService, useValue: { checkoutManualInventoryAudit } }
			]
		}).compile()
		handler = module.get(CheckoutInventoryAuditHandler)
		events = []
		const subscription = module.get(EventBus).subscribe((event) => {
			if (event instanceof CheckedOutInventoryEvent) events.push(event)
		})
		unsubscribe = () => subscription.unsubscribe()
	})

	afterEach(async () => {
		unsubscribe()
		await module.close()
		jest.useRealTimers()
	})

	it('publishes the checkout event only after the checkout completes', async () => {
		let resolveCheckout: (result: { executed: boolean; month: string }) => void = () => undefined
		const pending = new Promise<{ executed: boolean; month: string }>((resolve) => {
			resolveCheckout = resolve
		})
		checkoutManualInventoryAudit.mockReturnValue(pending)

		const execution = handler.execute(new CheckoutInventoryAuditCommand(month))
		await Promise.resolve()
		expect(events).toEqual([])
		resolveCheckout({ executed: true, month })
		await execution

		expect(events).toEqual([new CheckedOutInventoryEvent(month)])
	})

	it('does not publish an event when no checkout was performed', async () => {
		checkoutManualInventoryAudit.mockResolvedValue({ executed: false, month })

		await handler.execute(new CheckoutInventoryAuditCommand(month))

		expect(events).toEqual([])
	})

	it('does not publish an event when checkout fails', async () => {
		const failure = new Error('transaction failed')
		checkoutManualInventoryAudit.mockRejectedValue(failure)

		await expect(handler.execute(new CheckoutInventoryAuditCommand(month))).rejects.toBe(failure)
		expect(events).toEqual([])
	})
})
