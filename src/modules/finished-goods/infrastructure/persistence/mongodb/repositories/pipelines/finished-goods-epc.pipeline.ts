import type { FilterQuery, PipelineStage } from 'mongoose'

import { FinishedGoodsEpcDocument } from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'

export function createStockOutFacetPipeline(
	baseFilter: FilterQuery<FinishedGoodsEpcDocument>,
	quantities: ReadonlyArray<{ size_numcode: string; qty: number }>
): PipelineStage[] {
	const facets = quantities.reduce<PipelineStage.Facet['$facet']>((result, { size_numcode, qty }) => {
		result[size_numcode.replace('.', '')] = [
			{ $match: { ...baseFilter, size_numcode } },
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
			{ $limit: qty }
		]
		return result
	}, {})

	return [{ $facet: facets }]
}
