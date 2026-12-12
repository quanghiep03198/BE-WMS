import { createStockOutFacetPipeline } from '../finished-goods-epc.pipeline'

describe('createStockOutFacetPipeline', () => {
	it('matches each size and keeps its requested result limit', () => {
		expect(
			createStockOutFacetPipeline({ scannable: true, mo_no: ['MO-1', 'MO-2'] }, [
				{ size_numcode: '08', qty: 2 },
				{ size_numcode: '10.5', qty: 1 }
			])
		).toEqual([
			{
				$facet: {
					'08': [
						{ $match: { scannable: true, mo_no: ['MO-1', 'MO-2'], size_numcode: '08' } },
						{
							$project: {
								_id: 0,
								epc: 1,
								mo_no: 1,
								po: 1,
								size_numcode: 1,
								station_no: 1,
								factory_code_produce: 1
							}
						},
						{ $limit: 2 }
					],
					'105': [
						{ $match: { scannable: true, mo_no: ['MO-1', 'MO-2'], size_numcode: '10.5' } },
						{
							$project: {
								_id: 0,
								epc: 1,
								mo_no: 1,
								po: 1,
								size_numcode: 1,
								station_no: 1,
								factory_code_produce: 1
							}
						},
						{ $limit: 1 }
					]
				}
			}
		])
	})
})
