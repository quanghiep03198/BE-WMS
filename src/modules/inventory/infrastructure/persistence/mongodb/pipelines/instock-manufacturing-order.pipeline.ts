import omit from 'lodash/omit'
import pick from 'lodash/pick'
import type { FilterQuery, PipelineStage } from 'mongoose'

import { MoInventoryAuditDocument } from '../schemas/inventory-audit.schema'

export const instockManufacturingOrderPipeline = (
	filterQueries:
		| FilterQuery<{
				brand_name: string
				factory_shoes_style: string
				color_sn: string
				year_month: string
		  }>
		| FilterQuery<MoInventoryAuditDocument>
): Array<PipelineStage> => {
	return [
		{ $match: pick(filterQueries, 'year_month') },
		{
			$lookup: {
				from: 'daily_mo_inventory_ledger',
				let: { mo: { $toString: '$mo_no' } },
				pipeline: [
					{
						$match: {
							$expr: {
								$eq: [{ $toString: '$mo_no' }, '$$mo']
							}
						}
					},
					{ $sort: { date: -1 } },
					{ $limit: 1 },
					{
						$project: {
							_id: 0,
							last_inbound_date: '$date'
						}
					}
				],
				as: 'last_inbound'
			}
		},
		{
			$lookup: {
				from: 'manufacturing_orders',
				localField: 'mo_no',
				foreignField: 'mo_no',
				as: 'mo_info'
			}
		},
		{
			$set: {
				last_inbound_date: { $first: '$last_inbound.last_inbound_date' },
				brand_name: { $first: '$mo_info.brand_name' },
				factory_shoes_style: { $first: '$mo_info.factory_shoes_style' },
				color_sn: { $first: '$mo_info.color_sn' },
				order_qty: { $first: '$mo_info.order_qty' },
				instock_qty: {
					$sum: {
						$map: {
							input: {
								$objectToArray: { $ifNull: ['$size_ledger', {}] }
							},
							as: 'item',
							in: {
								$let: {
									vars: {
										v: '$$item.v'
									},
									in: {
										$add: [
											{ $ifNull: ['$$v.beginning_inventory_qty', 0] },
											{ $ifNull: ['$$v.stocked_in_qty', 0] },
											{ $multiply: [{ $ifNull: ['$$v.shipped_out_qty', 0] }, -1] },
											{ $ifNull: ['$$v.supplemental_stocked_in_qty', 0] },
											{ $multiply: [{ $ifNull: ['$$v.supplemental_shipped_out_qty', 0] }, -1] }
										]
									}
								}
							}
						}
					}
				},
				size_ledger: {
					$map: {
						input: {
							$objectToArray: { $ifNull: ['$size_ledger', {}] }
						},
						as: 'item',
						in: {
							size_numcode: '$$item.k',
							qty: {
								$let: {
									vars: {
										v: '$$item.v'
									},
									in: {
										$add: [
											{ $ifNull: ['$$v.beginning_inventory_qty', 0] },
											{ $ifNull: ['$$v.stocked_in_qty', 0] },
											{ $multiply: [{ $ifNull: ['$$v.shipped_out_qty', 0] }, -1] },
											{ $ifNull: ['$$v.supplemental_stocked_in_qty', 0] },
											{ $multiply: [{ $ifNull: ['$$v.supplemental_shipped_out_qty', 0] }, -1] }
										]
									}
								}
							}
						}
					}
				}
			}
		},
		{ $match: { instock_qty: { $gt: 0 }, ...omit(filterQueries, 'year_month') } },
		{
			$project: {
				_id: 0,
				mo_no: 1,
				last_inbound_date: 1,
				order_qty: 1,
				instock_qty: 1,
				size_ledger: 1
			}
		},
		{ $sort: { mo_no: -1, last_inbound_date: -1 } }
	]
}
