import { ExcessInboundOrderException } from '../../exceptions/excess-order.exception'
import { SizeNumber } from '../../value-objects/size-number.vo'
import { MoExchangeTransaction } from '../mo-exchange-transaction.model'

describe('MoExchangeTransaction inbound limit', () => {
	const target = {
		mo_no: 'TARGET',
		factory_shoes_style: 'style',
		color_sn: 'color',
		sizes: [new SizeNumber('8'), new SizeNumber('9')]
	}

	it('allows effective inbound to reach the order limit', () => {
		const transaction = new MoExchangeTransaction(
			[source('SOURCE', ['E1', 'E2'], [{ size_numcode: new SizeNumber('08'), qty: 2 }])],
			target,
			[progress('8', 10, 5, 3)]
		)
		expect(transaction.startTransaction()).toEqual(['E1', 'E2'])
	})

	it('rejects the sum from multiple source MOs for a size over the limit without applying an event', () => {
		const transaction = new MoExchangeTransaction(
			[
				source('SOURCE1', ['E1'], [{ size_numcode: new SizeNumber('8'), qty: 1 }]),
				source('SOURCE2', ['E2'], [{ size_numcode: new SizeNumber('8'), qty: 1 }])
			],
			target,
			[progress('8', 10, 6, 3)]
		)
		expect(() => transaction.startTransaction()).toThrow(ExcessInboundOrderException)
		expect(transaction.getUncommittedEvents()).toHaveLength(0)
	})

	it('checks each affected size without counting EPCs that do not change the ledger', () => {
		const transaction = new MoExchangeTransaction(
			[source('SOURCE', ['E1', 'E2', 'E3'], [{ size_numcode: new SizeNumber('9'), qty: 1 }])],
			target,
			[progress('8', 2, 2, 0), progress('9', 4, 2, 1)]
		)
		expect(transaction.startTransaction()).toEqual(['E1', 'E2', 'E3'])
	})

	it('rejects an affected size missing from the target ledger', () => {
		const transaction = new MoExchangeTransaction(
			[source('SOURCE', ['E1'], [{ size_numcode: new SizeNumber('8'), qty: 1 }])],
			target,
			[]
		)
		expect(() => transaction.startTransaction()).toThrow(ExcessInboundOrderException)
	})

	function source(mo_no: string, epcs: string[], stocked_in_sizes: Array<{ size_numcode: SizeNumber; qty: number }>) {
		return { mo_no, epcs, factory_shoes_style: 'style', color_sn: 'color', sizes: target.sizes, stocked_in_sizes }
	}

	function progress(size: string, order_qty: number, instock_qty: number, shipped_out_qty: number) {
		return { size_numcode: new SizeNumber(size), order_qty, instock_qty, shipped_out_qty }
	}
})
