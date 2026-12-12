import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { ElectronicProductCode } from '@modules/finished-goods/domain/value-objects/epc.vo'

export function pendingInventoryFluctuationPipeline(scannedEpcs: Array<ElectronicProductCode>) {
	return [
		{
			$match: {
				epc: { $in: scannedEpcs.map((epc) => epc.getStockKeepingUnit()) }
			}
		},
		{
			$group: {
				_id: {
					mo_no: '$mo_no',
					factory_code_produce: '$factory_code_produce',
					factory_shoes_style: '$factory_shoes_style',
					color_sn: '$color_sn',
					size_numcode: '$size_numcode'
				},
				po: { $first: '$po' },
				stocked_in_qty: {
					$sum: {
						$cond: [
							{
								$and: [{ $eq: ['$status', FinishedGoodsEpcStatus.IN_STOCK] }, { $eq: ['$inbound_times', 1] }]
							},
							1,
							0
						]
					}
				},
				total_recall_tx: {
					$sum: {
						$cond: [{ $eq: ['$status', FinishedGoodsEpcStatus.RECALLED] }, 1, 0]
					}
				},
				total_return_tx: {
					$sum: {
						$cond: [
							{
								$and: [{ $eq: ['$status', FinishedGoodsEpcStatus.IN_STOCK] }, { $gt: ['$inbound_times', 1] }]
							},
							1,
							0
						]
					}
				},
				shipped_out_qty: {
					$sum: {
						$cond: [{ $eq: ['$status', FinishedGoodsEpcStatus.SHIPPED] }, 1, 0]
					}
				}
			}
		},
		{
			$group: {
				_id: {
					mo_no: '$_id.mo_no',
					factory_code_produce: '$_id.factory_code_produce',
					factory_shoes_style: '$_id.factory_shoes_style',
					color_sn: '$_id.color_sn'
				},
				po: { $first: '$po' },
				size_ledger: {
					$push: {
						k: '$_id.size_numcode',
						v: {
							stocked_in_qty: '$stocked_in_qty',
							total_recall_tx: '$total_recall_tx',
							total_return_tx: '$total_return_tx',
							shipped_out_qty: '$shipped_out_qty'
						}
					}
				}
			}
		},
		{
			$project: {
				_id: 0,
				mo_no: '$_id.mo_no',
				po: {
					$cond: {
						if: { $eq: ['$po', null] },
						then: '$$REMOVE',
						else: '$po'
					}
				},
				factory_code_produce: '$_id.factory_code_produce',
				factory_shoes_style: '$_id.factory_shoes_style',
				color_sn: '$_id.color_sn',
				size_ledger: { $arrayToObject: '$size_ledger' }
			}
		}
	]
}
