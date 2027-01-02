import 'dotenv/config'

import { omit } from 'lodash'
import mssql from 'mssql'

import { MongoManager } from '../../migrations/libs/mongoose'
import { MssqlManager } from '../../migrations/libs/mssql'
import { getArgs } from '../../migrations/utils/get-args'
import { Logger } from '../../migrations/utils/logger'

const args = getArgs({ mongoDbName: { type: 'string' }, mo: { type: 'string' } })

async function main() {
	const logger = new Logger()

	if (process.env.DB_HOST !== '10.30.0.18') {
		logger.error('This script can only be run against the host 10.30.0.18')
		process.exit(1)
	}

	if (
		typeof process.env.MONGO_URI !== 'string' ||
		process.env.MONGO_URI.replaceAll('mongodb://', '')
			.split(',')
			.some((ip) => !['localhost', '127.0.0.1'].includes(ip.split(':')[0]))
	) {
		logger.error('This script can only be run with a local MongoDB instance')
		process.exit(1)
	}

	if (!args.mongoDbName) {
		logger.error('Missing required argument: --mongoDbName <mongo_db_name>')
		process.exit(1)
	}

	if (!args.mo) {
		logger.error('Missing required argument: --mo <mo_number>')
		process.exit(1)
	}

	const mssqlManager = new MssqlManager('10.30.0.18')
	const mongoManager = new MongoManager(args.mongoDbName)

	await mssqlManager.connect()
	await mongoManager.connect()

	try {
		await mssqlManager.query(/* SQL */ `DELETE FROM DV_DATA_LAKE.dbo.dv_InvRFIDrecorddet WHERE mo_no = @mo_no`, {
			mo_no: { type: mssql.NVarChar(9), value: args.mo }
		})

		await mongoManager.withTransaction(async (session) => {
			const purchaseOrders = await mongoManager
				.getRepository('finished_goods_epcs')
				.distinct('po', { scannable: false, mo_no: args.mo, status: 'shipped' }, { session })
			// * Reset shipping progress for the related purchase orders

			if (purchaseOrders.length > 0) {
				const [{ shipping_progress: shippingProgress }] = await mongoManager
					.getRepository('purchase_orders')
					.aggregate(
						[
							{
								$match: { po: { $in: purchaseOrders } }
							},
							{
								$project: {
									_id: 0,
									po: 1,
									shipping_progress: {
										$arrayToObject: {
											$map: {
												input: {
													$objectToArray: '$shipping_progress'
												},
												as: 'size',
												in: {
													k: '$$size.k',
													v: {
														order_qty: '$$size.v.order_qty',
														shipped_out_qty: {
															$literal: 0
														}
													}
												}
											}
										}
									}
								}
							}
						],
						{ session }
					)
					.toArray()

				await mongoManager
					.getRepository('purchase_orders')
					.updateOne(
						{ po: { $in: purchaseOrders } },
						{ $set: { shipping_progress: shippingProgress } },
						{ session }
					)
			}

			const [{ size_ledger: masterInventoryVariation }] = await mongoManager
				.getRepository('manufacturing_orders')
				.aggregate<{
					mo_no: string
					size_ledger: Record<string, { order_qty: number; stocked_in_qty: number; shipped_out_qty: number }>
				}>(
					[
						{
							$match: { mo_no: args.mo }
						},
						{
							$project: {
								_id: 0,
								mo_no: 1,
								size_ledger: {
									$arrayToObject: {
										$map: {
											input: {
												$objectToArray: '$size_ledger'
											},
											as: 'size',
											in: {
												k: '$$size.k',

												v: {
													order_qty: '$$size.v.order_qty',

													stocked_in_qty: {
														$literal: 0
													},

													total_recall_tx: {
														$literal: 0
													},

													total_return_tx: {
														$literal: 0
													},

													shipped_out_qty: {
														$literal: 0
													}
												}
											}
										}
									}
								}
							}
						}
					],
					{ session }
				)
				.toArray()

			// * Reset manufacturing order and monthly inventory audit ledger
			await mongoManager
				.getRepository('manufacturing_orders')
				.updateOne({ mo_no: args.mo }, { $set: { size_ledger: masterInventoryVariation } }, { session })

			await mongoManager.getRepository('mo_inventory_audit').deleteMany({ mo_no: args.mo }, { session })

			const dailyInventoryVariation: any = {}
			for (const size in masterInventoryVariation) {
				dailyInventoryVariation[size] = omit(masterInventoryVariation[size], 'order_qty')
			}

			// * Delete all related daily inventory and shipping progress records
			await mongoManager.getRepository('daily_mo_inventory_ledger').deleteMany({ mo_no: args.mo }, { session })
			await mongoManager
				.getRepository('daily_po_shipping_progress')
				.deleteMany({ po: { $in: purchaseOrders } }, { session })

			// * Reset EPC status
			await mongoManager.getRepository('finished_goods_epcs').updateMany(
				{ mo_no: args.mo },
				{
					$set: {
						status: 'scanning',
						inbound_times: 0,
						scannable: true,
						deleted: false,
						current_station: 'WH101'
					},
					$unset: {
						previous_status: undefined,
						inbound_at: undefined,
						outbound_at: undefined,
						recalled_at: undefined,
						returned_at: undefined,
						storage_location: undefined,
						previous_storage_location: undefined,
						assembly_line: undefined,
						outbound_device_sn: undefined,
						po: undefined
					}
				},
				{ session }
			)

			logger.info('✅ Test data reset completed successfully.')
		})
	} catch (error) {
		if (error instanceof Error) logger.error(error)
	} finally {
		await mssqlManager.disconnect()
		process.exit(0)
	}
}

main()
