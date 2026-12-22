import { model } from 'mongoose'

import { GetCurrentStockTxHandler } from '@modules/finished-goods/application/queries/get-current-tx/handlers/get-current-stock-tx.handler'
import { MoInventoryAuditSchema } from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema'
import { ManufacturingOrderSchema } from '@modules/order/schemas/manufacturing-order.schema'
import { DailyMoInventoryLedgerSchema } from '../../schemas/daily-mo-inventory-ledger.schema'
import { FinishedGoodsEpcMatchSchema } from '../../schemas/epc-match.schema'
import { FinishedGoodsEpcSchema } from '../../schemas/finished-goods-epc.schema'
import { InventoryLedgerRepository } from '../inventory-ledger.repository'

describe('MO swap revision schema', () => {
	it.each([
		['Epc', FinishedGoodsEpcSchema],
		['Match', FinishedGoodsEpcMatchSchema],
		['Order', ManufacturingOrderSchema],
		['Audit', MoInventoryAuditSchema]
	])('stores and validates the %s revision as a non-negative integer', (name, schema) => {
		const Document = model(`MoSwapRevisionTest${name}`, schema)
		const good = new Document({ revision: '4' })
		const bad = new Document({ revision: -1 })
		const fraction = new Document({ revision: 1.5 })

		expect(good.get('revision')).toBe(4)
		expect(good.validateSync(['revision'])).toBeUndefined()
		expect(bad.validateSync(['revision'])?.errors.revision).toBeDefined()
		expect(fraction.validateSync(['revision'])?.errors.revision).toBeDefined()
	})

	describe('decimal size ledger keys', () => {
		it('retains decimal keys when validating manufacturing-order and audit ledgers', () => {
			const Order = model('DecimalSizeOrderTest', ManufacturingOrderSchema)
			const Audit = model('DecimalSizeAuditTest', MoInventoryAuditSchema)
			const order = new Order({
				size_ledger: {
					'05.5': { order_qty: 10, stocked_in_qty: 4, total_recall_tx: 0, total_return_tx: 0, shipped_out_qty: 1 }
				}
			})
			const audit = new Audit({
				size_ledger: {
					'06.5': {
						order_qty: 10,
						beginning_inventory_qty: 1,
						stocked_in_qty: 4,
						shipped_out_qty: 1,
						supplemental_stocked_in_qty: 0,
						supplemental_shipped_out_qty: 0
					}
				}
			})

			expect(order.validateSync(['size_ledger'])).toBeUndefined()
			expect(audit.validateSync(['size_ledger'])).toBeUndefined()
			expect(order.toObject().size_ledger['05.5'].stocked_in_qty).toBe(4)
			expect(audit.toObject().size_ledger['06.5'].shipped_out_qty).toBe(1)
		})

		it('retains decimal keys in the daily ledger and transaction history', () => {
			const Ledger = model('DecimalSizeDailyLedgerTest', DailyMoInventoryLedgerSchema)
			const ledger = new Ledger({
				size_ledger: { '05.5': { stocked_in_qty: 4, total_recall_tx: 1, total_return_tx: 0 } },
				transaction_history: {
					tx1: {
						time: '10:00',
						assembly_line: '64a000000000000000000001',
						size_ledger: { '06.5': { stocked_in_qty: 4, total_recall_tx: 1, total_return_tx: 0 } }
					}
				}
			})

			expect(ledger.validateSync(['size_ledger', 'transaction_history'])).toBeUndefined()
			expect(ledger.size_ledger['05.5'].stocked_in_qty).toBe(4)
			expect(ledger.transaction_history.get('tx1').size_ledger['06.5'].total_recall_tx).toBe(1)
			expect(ledger.transaction_history.get('tx1').total_balance).toBe(3)
		})

		it('casts and validates order and audit size quantities and retains their virtuals', () => {
			const Order = model('DecimalSizeOrderValidationTest', ManufacturingOrderSchema)
			const Audit = model('DecimalSizeAuditValidationTest', MoInventoryAuditSchema)
			const order = new Order({
				size_ledger: {
					'05.5': {
						order_qty: '10',
						stocked_in_qty: '4',
						total_recall_tx: 0,
						total_return_tx: 0,
						shipped_out_qty: 1
					}
				}
			})
			const audit = new Audit({
				size_ledger: {
					'06.5': {
						order_qty: '10',
						beginning_inventory_qty: 1,
						stocked_in_qty: 4,
						shipped_out_qty: 1,
						supplemental_stocked_in_qty: 0,
						supplemental_shipped_out_qty: 0
					}
				}
			})
			expect(order.validateSync(['size_ledger'])).toBeUndefined()
			expect(order.toObject().size_ledger['05.5']).toMatchObject({ order_qty: 10, instock_qty: 3, missing_qty: 7 })
			expect(audit.validateSync(['size_ledger'])).toBeUndefined()
			expect(audit.size_ledger['06.5'].final_inventory_qty).toBe(4)
			expect(audit.toObject().size_ledger['06.5'].order_qty).toBe(10)
			expect(
				new Order({ size_ledger: { '05.5': { order_qty: 'invalid' } } }).validateSync(['size_ledger'])
			).toBeDefined()
			expect(new Audit({ size_ledger: { '06.5': {} } }).validateSync(['size_ledger'])).toBeDefined()
			expect(new Order({ size_ledger: 42 }).validateSync(['size_ledger'])).toBeDefined()
		})

		it('casts and defaults transaction quantities for decimal sizes', () => {
			const Ledger = model('DecimalSizeDailyDefaultsTest', DailyMoInventoryLedgerSchema)
			const ledger = new Ledger({
				size_ledger: { '05.5': { stocked_in_qty: '4' } },
				transaction_history: {
					tx1: {
						time: '10:00',
						assembly_line: '64a000000000000000000001',
						size_ledger: { '05.5': { stocked_in_qty: '4' } }
					}
				}
			})
			expect(ledger.validateSync(['size_ledger', 'transaction_history'])).toBeUndefined()
			expect(ledger.size_ledger['05.5']).toMatchObject({ stocked_in_qty: 4, total_recall_tx: 0, total_return_tx: 0 })
			expect(ledger.transaction_history.get('tx1').total_balance).toBe(4)
		})

		it('hydrates decimal size quantities with their defaults and virtuals', () => {
			const Order = model('DecimalHydratedOrderTest', ManufacturingOrderSchema)
			const Ledger = model('DecimalHydratedLedgerTest', DailyMoInventoryLedgerSchema)
			const order = Order.hydrate({
				size_ledger: {
					'05.5': { order_qty: 10, stocked_in_qty: 4, total_recall_tx: 0, total_return_tx: 0, shipped_out_qty: 1 }
				}
			})
			const ledger = Ledger.hydrate({
				size_ledger: { '05.5': { stocked_in_qty: 4 } },
				transaction_history: {
					tx1: {
						time: '10:00',
						assembly_line: '64a000000000000000000001',
						size_ledger: { '05.5': { stocked_in_qty: 4 } }
					}
				}
			})
			expect(order.size_ledger['05.5'].instock_qty).toBe(3)
			expect(order.toObject().size_ledger['05.5'].missing_qty).toBe(7)
			expect(ledger.size_ledger['05.5'].total_recall_tx).toBe(0)
			expect(ledger.transaction_history.get('tx1').total_balance).toBe(4)
			expect(order.isModified()).toBe(false)
			expect(ledger.isModified()).toBe(false)
		})

		it('reads decimal sizes in current stock transactions', async () => {
			const changes = { '05.5': { stocked_in_qty: 4, total_recall_tx: 1, total_return_tx: 0 } }
			const tx = { time: '10:00', tx_type: 'stock_in', size_ledger: changes, voided: false }
			const epcs = { aggregateWithDeleted: jest.fn().mockResolvedValue([{ id: 'tx1', changes }]) }
			const ledger = {
				find: jest.fn().mockReturnValue({
					populate: jest.fn().mockResolvedValue([{ mo_no: 'MO-1', transaction_history: new Map([['tx1', tx]]) }])
				})
			}
			const result = await new GetCurrentStockTxHandler(epcs as never, ledger as never).execute()
			expect(result).toHaveLength(1)
			expect(result[0]).toMatchObject({ id: 'tx1', qty: 3, reversible: true, changes })
		})

		it('reads decimal sizes in inbound history', async () => {
			const history = {
				time: '10:00',
				tx_type: 'stock_in',
				voided: false,
				size_ledger: { '05.5': { stocked_in_qty: 4, total_recall_tx: 0, total_return_tx: 1 } }
			}
			const ledger = { mo_no: 'MO-1', date: '2026-01-01', transaction_history: new Map([['tx1', history]]) }
			const query = {
				read: jest.fn().mockReturnThis(),
				session: jest.fn().mockReturnThis(),
				exec: jest.fn().mockResolvedValue(ledger)
			}
			const repository = new InventoryLedgerRepository(
				{} as never,
				{} as never,
				{ findOne: jest.fn().mockReturnValue(query) } as never,
				{} as never,
				{} as never,
				{} as never,
				{ tx: {} } as never
			)
			expect(await repository.getInboundTransactionHistory('tx1')).toMatchObject({
				id: 'tx1',
				qty: 5,
				changes: { '05.5': { stocked_in_qty: 4, total_return_tx: 1, total_recall_tx: 0, shipped_out_qty: 0 } }
			})
		})
	})
})
