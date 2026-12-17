import { GetCurrentShippingTxHandler } from './get-current-shipping-tx.handler'

type PersistedShipping = {
	last_tx: string
	po: string
	mo_no: string
	size_ledger: Record<string, { shipped_out_qty: number }>
}

describe('GetCurrentShippingTxHandler', () => {
	const packing: Record<string, Record<string, number>> = { 'MO-1': { '05': 2, '06': 1 }, 'MO-2': { '07': 3 } }
	const matchingEpcs: PersistedShipping[] = [
		{ last_tx: 'TX-1', po: 'PO-1', mo_no: 'MO-2', size_ledger: { '07': { shipped_out_qty: 3 } } },
		{
			last_tx: 'TX-1',
			po: 'PO-1',
			mo_no: 'MO-1',
			size_ledger: { '05': { shipped_out_qty: 2 }, '06': { shipped_out_qty: 1 } }
		}
	]

	function createHandler(
		persisted: PersistedShipping[],
		options: { voided?: boolean; packing?: typeof packing } = {}
	) {
		const progress = {
			po: 'PO-1',
			transaction_history: {
				'TX-1': { time: '10:30', packing: options.packing ?? packing, voided: options.voided ?? false }
			}
		}
		const epcs = { aggregate: jest.fn().mockResolvedValue(persisted) }
		const dailyProgress = { find: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([progress]) }) }
		return new GetCurrentShippingTxHandler(epcs as never, dailyProgress as never)
	}

	it('BR-07: đối soát đầy đủ nhiều MO không phụ thuộc thứ tự và giữ nguyên dữ liệu giao dịch', async () => {
		const result = await createHandler(matchingEpcs).execute()

		expect(result).toEqual([
			{
				id: 'TX-1',
				po: 'PO-1',
				qty: 6,
				tx_at: '10:30',
				tx_type: 'stock_out',
				voided: false,
				reversible: true,
				changes: [
					{ mo_no: 'MO-1', size_ledger: { '05': { shipped_out_qty: 2 }, '06': { shipped_out_qty: 1 } } },
					{ mo_no: 'MO-2', size_ledger: { '07': { shipped_out_qty: 3 } } }
				]
			}
		])
	})

	it.each([
		['không có EPC', []],
		['thiếu MO', [matchingEpcs[1]]],
		['sai PO', matchingEpcs.map((epc) => ({ ...epc, po: 'PO-2' }))],
		[
			'sai số lượng',
			[
				matchingEpcs[0],
				{ ...matchingEpcs[1], size_ledger: { '05': { shipped_out_qty: 1 }, '06': { shipped_out_qty: 1 } } }
			]
		],
		[
			'thừa size',
			[
				matchingEpcs[0],
				{
					...matchingEpcs[1],
					size_ledger: { '05': { shipped_out_qty: 2 }, '06': { shipped_out_qty: 1 }, '08': { shipped_out_qty: 1 } }
				}
			]
		],
		[
			'thừa MO',
			[
				...matchingEpcs,
				{ last_tx: 'TX-1', po: 'PO-1', mo_no: 'MO-3', size_ledger: { '08': { shipped_out_qty: 1 } } }
			]
		]
	])('BR-07: không cho đảo ngược khi %s', async (_description, persisted) => {
		const [transaction] = await createHandler(persisted).execute()
		expect(transaction.reversible).toBe(false)
	})

	it('BR-07: không cho đảo ngược giao dịch đã void dù EPC khớp', async () => {
		const [transaction] = await createHandler(matchingEpcs, { voided: true }).execute()
		expect(transaction.reversible).toBe(false)
	})

	it('BR-07: không cho đảo ngược khi EPC thừa size trong giao dịch một MO', async () => {
		const persisted = [
			{
				...matchingEpcs[1],
				size_ledger: { '05': { shipped_out_qty: 2 }, '06': { shipped_out_qty: 1 }, '08': { shipped_out_qty: 1 } }
			}
		]
		const [transaction] = await createHandler(persisted, { packing: { 'MO-1': { '05': 2, '06': 1 } } }).execute()
		expect(transaction.reversible).toBe(false)
	})

	it('BR-07: không dùng EPC của PO khác để đối soát', async () => {
		const persisted = [{ ...matchingEpcs[1], po: 'PO-2' }]
		const [transaction] = await createHandler(persisted, { packing: { 'MO-1': { '05': 2, '06': 1 } } }).execute()
		expect(transaction.reversible).toBe(false)
	})

	it('BR-07: bỏ qua EPC cùng mã giao dịch nhưng thuộc PO khác', async () => {
		const persisted = [matchingEpcs[1], { ...matchingEpcs[1], po: 'PO-2' }]
		const [transaction] = await createHandler(persisted, { packing: { 'MO-1': { '05': 2, '06': 1 } } }).execute()
		expect(transaction.reversible).toBe(true)
	})

	it('BR-07: không cho đảo ngược giao dịch không có MO', async () => {
		const [transaction] = await createHandler([], { packing: {} }).execute()
		expect(transaction.reversible).toBe(false)
	})
})
