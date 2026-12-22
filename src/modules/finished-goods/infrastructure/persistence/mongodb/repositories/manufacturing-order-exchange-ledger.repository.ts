import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { format } from 'date-fns'
import type { ClientSession } from 'mongoose'

import { incrementSizeLedger, setLiteralField } from '@common/helpers/mongo-literal-field'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { ManufacturingOrderCapacityExceededError } from '@modules/finished-goods/application/exceptions/manufacturing-order-capacity-exceeded.exception'
import { guardInventoryAuditWrites } from '@modules/inventory/infrastructure/persistence/mongodb/repositories/inventory-audit-write-guard'
import {
	MoInventoryAudit,
	MoInventoryAuditModel
} from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema'
import {
	InventoryAuditWriteGuard,
	InventoryAuditWriteGuardModel
} from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-closure.schema'
import { ManufacturingOrder, ManufacturingOrderModel } from '@modules/order/schemas/manufacturing-order.schema'
import { createManufacturingOrderCapacityFilter } from './pipelines/manufacturing-order-exchange-ledger.pipeline'

export type ManufacturingOrderExchangeLedgerChanges = Map<
	string,
	Map<string, { stockedInQty: number; shippedOutQty: number }>
>

@Injectable()
export class ManufacturingOrderExchangeLedgerRepository {
	constructor(
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly manufacturingOrderModel: ManufacturingOrderModel,
		@InjectModel(MoInventoryAudit.name, DATA_WAREHOUSE_CONNECTION)
		private readonly moInventoryAuditModel: MoInventoryAuditModel,
		@InjectModel(InventoryAuditWriteGuard.name, DATA_WAREHOUSE_CONNECTION)
		private readonly writeGuardModel: InventoryAuditWriteGuardModel
	) {}

	public async reconcile(changes: ManufacturingOrderExchangeLedgerChanges, session: ClientSession): Promise<void> {
		for (const [mo, sizes] of changes) {
			for (const [size, delta] of sizes) {
				if (delta.stockedInQty === 0 && delta.shippedOutQty === 0) sizes.delete(size)
			}
			if (sizes.size === 0) changes.delete(mo)
		}
		if (changes.size === 0) return

		const orders = await this.manufacturingOrderModel
			.find({ mo_no: { $in: [...changes.keys()] } })
			.read('primary')
			.session(session)
			.lean()
		const ordersByMo = new Map(orders.map((order) => [order.mo_no, order]))
		const yearMonth = format(new Date(), 'yyyy-MM')
		await guardInventoryAuditWrites(this.writeGuardModel, session, [yearMonth], [...changes.keys()])

		for (const [mo, sizes] of changes) {
			const order = ordersByMo.get(mo)
			if (!order?.size_ledger) throw new Error(`Missing manufacturing order ledger: ${mo}`)
			for (const size of sizes.keys()) {
				if (!Object.hasOwn(order.size_ledger, size) || size.startsWith('$'))
					throw new Error(`Missing or invalid size ${size} in manufacturing order ${mo}`)
			}

			const literalSizes = [...sizes.keys(), ...Object.keys(order.size_ledger)].some((size) => size.includes('.'))
			const increments: Record<string, number> = {}
			for (const [size, delta] of sizes) {
				if (delta.stockedInQty !== 0) increments[`size_ledger.${size}.stocked_in_qty`] = delta.stockedInQty
				if (delta.shippedOutQty !== 0) increments[`size_ledger.${size}.shipped_out_qty`] = delta.shippedOutQty
			}
			const update = await this.manufacturingOrderModel.updateOne(
				createManufacturingOrderCapacityFilter(mo, sizes),
				literalSizes
					? [
							{
								$set: {
									size_ledger: incrementSizeLedger(increments),
									revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
								}
							}
						]
					: { $inc: { ...increments, revision: 1 } },
				{ session }
			)
			if (update.matchedCount !== 1) throw new ManufacturingOrderCapacityExceededError()

			const audit = await this.moInventoryAuditModel
				.findOne({ mo_no: mo, year_month: yearMonth })
				.read('primary')
				.session(session)
				.lean()
			const defaults: Record<string, number> = {}
			for (const [size, ledger] of Object.entries(order.size_ledger)) {
				if (audit && Object.hasOwn(audit.size_ledger, size)) continue
				defaults[`size_ledger.${size}.order_qty`] = ledger.order_qty
				defaults[`size_ledger.${size}.beginning_inventory_qty`] = 0
				if (!sizes.has(size)) defaults[`size_ledger.${size}.stocked_in_qty`] = 0
				if ((sizes.get(size)?.shippedOutQty ?? 0) === 0) defaults[`size_ledger.${size}.shipped_out_qty`] = 0
				defaults[`size_ledger.${size}.supplemental_stocked_in_qty`] = 0
				defaults[`size_ledger.${size}.supplemental_shipped_out_qty`] = 0
			}
			let auditLedger: string | Record<string, unknown> = '$size_ledger'
			if (literalSizes) {
				for (const [size, ledger] of Object.entries(order.size_ledger)) {
					if (audit && Object.hasOwn(audit.size_ledger, size)) continue
					const initial = {
						order_qty: ledger.order_qty,
						beginning_inventory_qty: 0,
						...(!sizes.has(size) && { stocked_in_qty: 0 }),
						...((sizes.get(size)?.shippedOutQty ?? 0) === 0 && { shipped_out_qty: 0 }),
						supplemental_stocked_in_qty: 0,
						supplemental_shipped_out_qty: 0
					}
					auditLedger = setLiteralField(auditLedger, size, (previous) => ({
						$mergeObjects: [{ $ifNull: [previous, {}] }, { $literal: initial }]
					}))
				}
			}
			await this.moInventoryAuditModel.updateOne(
				{ mo_no: mo, year_month: yearMonth },
				literalSizes
					? [
							{
								$set: {
									size_ledger: incrementSizeLedger(increments, auditLedger),
									inventory_closure_status: {
										$cond: [{ $eq: [{ $type: '$_id' }, 'missing'] }, 'pending', '$inventory_closure_status']
									},
									revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
								}
							}
						]
					: {
							$setOnInsert: { mo_no: mo, year_month: yearMonth, inventory_closure_status: 'pending' },
							$set: defaults,
							$inc: { ...increments, revision: 1 }
						},
				{ session, upsert: true }
			)
		}
	}
}
