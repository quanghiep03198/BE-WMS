import { format } from 'date-fns'
import omit from 'lodash/omit'
import { type FilterQuery, type PipelineStage } from 'mongoose'

import { type MoInventoryAuditDocument } from '../schemas/inventory-audit.schema'

export const stagingPurchaseOrdersPipeline = (
	filterQueries: FilterQuery<MoInventoryAuditDocument>
): Array<PipelineStage> => {
	return [
		{
			$match: omit(filterQueries, 'year_month')
		},
		{
			$set: {
				shipping_items: { $objectToArray: { $ifNull: ['$shipping_progress', {}] } }
			}
		},
		{
			$set: {
				size_ledger: {
					$map: {
						input: '$shipping_items',
						as: 'item',
						in: {
							size_numcode: '$$item.k',
							qty: { $ifNull: ['$$item.v.shipped_out_qty', 0] }
						}
					}
				}
			}
		},
		{
			$lookup: {
				from: 'daily_po_shipping_progress',
				localField: 'po',
				foreignField: 'po',
				pipeline: [
					{ $match: { date: { $gte: format(new Date(), 'yyyy-MM-dd') } } },
					{ $sort: { date: -1 } },
					{ $limit: 1 },
					{ $project: { _id: 0, date: 1 } }
				],
				as: 'last_outbound_doc'
			}
		},
		{
			$set: {
				last_outbound_date: { $ifNull: [{ $first: '$last_outbound_doc.date' }, null] },
				shipped_out_qty: { $sum: '$size_ledger.qty' }
			}
		},
		{ $match: { $or: [{ 'last_outbound_doc.0': { $exists: true } }, { shipped_out_qty: 0 }] } },
		{
			$project: {
				_id: 0,
				po: 1,
				last_outbound_date: 1,
				order_qty: 1,
				xf_date: 1,
				shipped_out_qty: 1,
				size_ledger: 1
			}
		}
	]
}
