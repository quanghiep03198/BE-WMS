import { model, mongo } from 'mongoose'

import { ExcessOutboundOrderException } from '@modules/finished-goods/domain/exceptions/excess-order.exception'
import { PurchaseOrderSchema } from '@modules/order/schemas/purchase-order.schema'
import { ShippingProgressMongoRepository } from '../shipping-progress-mongo.repository'

function evaluate(
	expression: unknown,
	document: Record<string, unknown>,
	variables: Record<string, unknown> = {}
): unknown {
	if (typeof expression === 'string' && expression.startsWith('$')) {
		const variable = expression.startsWith('$$')
		const [head, ...path] = expression.slice(variable ? 2 : 1).split('.')
		return path.reduce<unknown>(
			(value, key) => (value as Record<string, unknown> | undefined)?.[key],
			variable ? variables[head] : document[head]
		)
	}
	if (Array.isArray(expression)) return expression.map((item) => evaluate(item, document, variables))
	if (!expression || typeof expression !== 'object') return expression
	const object = expression as Record<string, unknown>
	if ('$literal' in object) return object.$literal
	if ('$ifNull' in object) {
		const values = evaluate(object.$ifNull, document, variables) as unknown[]
		return values.find((value) => value != null)
	}
	if ('$add' in object)
		return (evaluate(object.$add, document, variables) as number[]).reduce((total, value) => total + value, 0)
	if ('$lte' in object) {
		const [left, right] = evaluate(object.$lte, document, variables) as number[]
		return right != null && left <= right
	}
	if ('$and' in object) return (evaluate(object.$and, document, variables) as boolean[]).every(Boolean)
	if ('$getField' in object) {
		const { input, field } = object.$getField as Record<string, unknown>
		const source = evaluate(input, document, variables) as Record<string, unknown>
		return source[evaluate(field, document, variables) as string]
	}
	if ('$setField' in object) {
		const { input, field, value } = object.$setField as Record<string, unknown>
		return {
			...(evaluate(input, document, variables) as object),
			[evaluate(field, document, variables) as string]: evaluate(value, document, variables)
		}
	}
	if ('$mergeObjects' in object)
		return Object.assign({}, ...(evaluate(object.$mergeObjects, document, variables) as object[]))
	if ('$let' in object) {
		const letExpression = object.$let as { vars: Record<string, unknown>; in: unknown }
		const localVariables = Object.fromEntries(
			Object.entries(letExpression.vars).map(([key, value]) => [key, evaluate(value, document, variables)])
		)
		return evaluate(letExpression.in, document, { ...variables, ...localVariables })
	}
	return Object.fromEntries(Object.entries(object).map(([key, value]) => [key, evaluate(value, document, variables)]))
}

describe('ShippingProgressMongoRepository decimal sizes', () => {
	const session = { id: 'test-session' }
	const updateOne = jest.fn()
	const bulkWrite = jest.fn()
	const repository = new ShippingProgressMongoRepository(
		{ updateOne } as never,
		{ bulkWrite } as never,
		{ tx: session } as never
	)
	const change = {
		mo_no: 'MO1',
		po: 'PO1',
		factory_shoes_style: 'STYLE',
		color_sn: 'BLACK',
		size_ledger: { '05.5': { shipped_out_qty: 2 }, '6': { shipped_out_qty: 1 } }
	}

	beforeEach(() => {
		jest.resetAllMocks()
		updateOne.mockResolvedValue({ matchedCount: 1 })
		bulkWrite.mockResolvedValue({})
	})

	it('BR-02: guards and updates literal decimal sizes atomically within the transaction', async () => {
		await repository.applyShippingProgressForStockOut('tx1', [change, change])

		const [filter, update, options] = updateOne.mock.calls[0]
		const serializedFilter = JSON.stringify(filter)
		const serializedUpdate = JSON.stringify(update)
		expect(filter.po).toBe('PO1')
		expect(serializedFilter).toContain('"$literal":"05.5"')
		expect(serializedFilter).toContain('"$lte"')
		expect(serializedFilter).toContain('4')
		expect(serializedFilter).not.toContain('$shipping_progress.05.5')
		expect(filter.$expr.$and).toContainEqual({
			$lte: [
				{
					$add: [
						{
							$ifNull: [
								{
									$getField: {
										field: { $literal: 'shipped_out_qty' },
										input: {
											$ifNull: [
												{
													$getField: {
														field: { $literal: '05.5' },
														input: { $ifNull: ['$shipping_progress', {}] }
													}
												},
												{}
											]
										}
									}
								},
								0
							]
						},
						4
					]
				},
				{
					$getField: {
						field: { $literal: 'order_qty' },
						input: {
							$ifNull: [
								{ $getField: { field: { $literal: '05.5' }, input: { $ifNull: ['$shipping_progress', {}] } } },
								{}
							]
						}
					}
				}
			]
		})
		expect(serializedUpdate).toContain('"$setField"')
		expect(serializedUpdate).toContain('"$literal":"05.5"')
		expect(serializedUpdate).not.toContain('shipping_progress.05.5')
		expect(options.session).toBe(session)
		expect(bulkWrite.mock.calls[0][1].session).toBe(session)
	})

	it('retains the integer-only guarded increments and daily updates', async () => {
		await repository.applyShippingProgressForStockOut('tx1', [
			{ ...change, size_ledger: { '6': { shipped_out_qty: 2 } } }
		])

		expect(updateOne.mock.calls[0][0].$expr.$and).toEqual([
			{
				$lte: [
					{ $add: [{ $ifNull: ['$shipping_progress.6.shipped_out_qty', 0] }, 2] },
					'$shipping_progress.6.order_qty'
				]
			}
		])
		expect(updateOne.mock.calls[0][1]).toEqual({ $inc: { 'shipping_progress.6.shipped_out_qty': 2 } })
		const update = bulkWrite.mock.calls[0][0][0].updateOne.update
		expect(update.$inc).toEqual({ 'shipping_progress.MO1.6': 2 })
		expect(update.$set['transaction_history.tx1.packing.MO1.6']).toBe(2)
	})

	it('records decimal sizes literally in both daily progress and transaction packing', async () => {
		await repository.applyShippingProgressForStockOut('tx1', [change])

		const operation = bulkWrite.mock.calls[0][0][0].updateOne
		const serialized = JSON.stringify(operation.update)
		expect(operation.upsert).toBe(true)
		expect(serialized).toContain('"$literal":"05.5"')
		expect(serialized).not.toContain('MO1.05.5')
		expect(serialized).toContain('transaction_history.tx1.packing.MO1')
		expect(serialized).toContain('shipping_progress.MO1')
	})

	it('preserves neighboring sizes when applying the emitted decimal expressions', async () => {
		await repository.applyShippingProgressForStockOut('tx1', [change])
		const po = {
			shipping_progress: {
				'05': { order_qty: 8, shipped_out_qty: 2 },
				'05.5': { order_qty: 10, shipped_out_qty: 7 },
				'6': { order_qty: 4, shipped_out_qty: 1 }
			}
		}
		const [filter, pipeline] = updateOne.mock.calls[0]
		expect(evaluate(filter.$expr, po)).toBe(true)
		expect(
			evaluate(filter.$expr, {
				shipping_progress: { ...po.shipping_progress, '05.5': { order_qty: 8, shipped_out_qty: 7 } }
			})
		).toBe(false)
		expect(evaluate(filter.$expr, { shipping_progress: { '6': po.shipping_progress['6'] } })).toBe(false)
		expect(evaluate(pipeline[0].$set.shipping_progress, po)).toEqual({
			'05': { order_qty: 8, shipped_out_qty: 2 },
			'05.5': { order_qty: 10, shipped_out_qty: 9 },
			'6': { order_qty: 4, shipped_out_qty: 2 }
		})

		const daily = {
			shipping_progress: { MO1: { '05': 9, '05.5': 3, '6': 2 } },
			transaction_history: { tx1: { packing: { MO1: { '05': 9, '05.5': 1 } } } }
		}
		const dailySet = bulkWrite.mock.calls[0][0][0].updateOne.update[0].$set
		expect(evaluate(dailySet['shipping_progress.MO1'], daily)).toEqual({ '05': 9, '05.5': 5, '6': 3 })
		expect(evaluate(dailySet['transaction_history.tx1.packing.MO1'], daily)).toEqual({ '05': 9, '05.5': 2, '6': 1 })
	})

	it('keeps generated updates bounded for orders with many sizes', async () => {
		const size_ledger = Object.fromEntries(
			Array.from({ length: 7 }, (_, index) => [`${index}.5`, { shipped_out_qty: 1 }])
		)
		await repository.applyShippingProgressForStockOut('tx1', [{ ...change, size_ledger }])

		expect(JSON.stringify(updateOne.mock.calls[0][1]).length).toBeLessThan(10000)
		expect(JSON.stringify(bulkWrite.mock.calls[0][0]).length).toBeLessThan(10000)
	})

	it('BR-02: rejects a nonmatching limit guard before recording daily progress', async () => {
		updateOne.mockResolvedValue({ matchedCount: 0 })

		await expect(repository.applyShippingProgressForStockOut('tx1', [change])).rejects.toBeInstanceOf(
			ExcessOutboundOrderException
		)
		expect(bulkWrite).not.toHaveBeenCalled()
	})

	it('rejects stock-out without a purchase order without writing', async () => {
		await expect(
			repository.applyShippingProgressForStockOut('tx1', [{ ...change, po: null }])
		).rejects.toBeInstanceOf(ExcessOutboundOrderException)
		expect(updateOne).not.toHaveBeenCalled()
		expect(bulkWrite).not.toHaveBeenCalled()
	})

	it('retains decimal keys when validating purchase-order shipping progress', () => {
		const Order = model('DecimalShippingProgressTest', PurchaseOrderSchema)
		const order = new Order({ shipping_progress: { '05.5': { order_qty: 10, shipped_out_qty: 4 } } })

		expect(order.validateSync(['shipping_progress'])).toBeUndefined()
		expect(order.shipping_progress.get('05.5')).toMatchObject({ order_qty: 10, shipped_out_qty: 4 })
		expect(Array.from(order.shipping_progress.values())).toHaveLength(1)
		expect(order.toObject({ flattenMaps: true }).shipping_progress['05.5']).toMatchObject({
			order_qty: 10,
			shipped_out_qty: 4
		})
		expect(order.toJSON().shipping_progress['05.5']).toMatchObject({ order_qty: 10, shipped_out_qty: 4 })
		const stored = mongo.BSON.deserialize(mongo.BSON.serialize(order.toObject()))
		expect(stored.shipping_progress['05.5']).toMatchObject({ order_qty: 10, shipped_out_qty: 4 })
	})

	it('preserves quantity casting and required validation for decimal and integer sizes', () => {
		const Order = model('DecimalShippingProgressValidationTest', PurchaseOrderSchema)
		const valid = new Order({ shipping_progress: { '05.5': { order_qty: '10', shipped_out_qty: '4' } } })
		const invalid = new Order({ shipping_progress: { '6': { order_qty: 'bad' } } })

		expect(valid.validateSync(['shipping_progress'])).toBeUndefined()
		expect(valid.shipping_progress.get('05.5')).toMatchObject({ order_qty: 10, shipped_out_qty: 4 })
		expect(invalid.validateSync(['shipping_progress'])).toBeDefined()
	})

	it('validates shipping progress loaded from an existing document', () => {
		const Order = model('HydratedDecimalShippingProgressTest', PurchaseOrderSchema)
		const order = Order.hydrate({ shipping_progress: { '05.5': { order_qty: 10, shipped_out_qty: 4 } } })

		expect(order.validateSync(['shipping_progress'])).toBeUndefined()
		expect(order.shipping_progress.get('05.5')).toMatchObject({ order_qty: 10, shipped_out_qty: 4 })
	})

	it('tracks and casts shipping progress set on a hydrated document', () => {
		const Order = model('MutableDecimalShippingProgressTest', PurchaseOrderSchema)
		const order = Order.hydrate({ shipping_progress: { '6': { order_qty: 10, shipped_out_qty: 2 } } })

		order.shipping_progress.set('05.5', { order_qty: '10', shipped_out_qty: '4' } as never)

		expect(order.isModified('shipping_progress')).toBe(true)
		expect(order.shipping_progress.get('05.5')).toMatchObject({ order_qty: 10, shipped_out_qty: 4 })
		expect(order.validateSync(['shipping_progress'])).toBeUndefined()
		const update = mongo.BSON.deserialize(mongo.BSON.serialize(order.getChanges()))
		expect(update.$set.shipping_progress['05.5']).toMatchObject({ order_qty: 10, shipped_out_qty: 4 })
	})

	it('tracks a quantity edited in hydrated shipping progress', () => {
		const Order = model('MutableDecimalShippingQuantityTest', PurchaseOrderSchema)
		const order = Order.hydrate({ shipping_progress: { '05.5': { order_qty: 10, shipped_out_qty: 2 } } })

		order.shipping_progress.get('05.5').shipped_out_qty = 4

		expect(order.isModified('shipping_progress')).toBe(true)
		const update = mongo.BSON.deserialize(mongo.BSON.serialize(order.getChanges()))
		expect(update.$set.shipping_progress['05.5'].shipped_out_qty).toBe(4)
	})
})
