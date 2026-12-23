import { InjectTransactionHost, Propagation, Transactional, TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { format } from 'date-fns'
import { mongo, type FilterQuery, type Model } from 'mongoose'

import { VALID_EPC_PATTERN } from '@common/constants/regex'
import { setLiteralField } from '@common/helpers/mongo-literal-field'
import { MongoQueryBuilder } from '@common/helpers/mongo-query-builder'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { incrementSizeLedger } from '@modules/_shared/helpers/size-ledger-transformer.helper'
import {
	MoSwapConcurrencyException,
	type ExchangeInput,
	type IMoSwapUnitOfWork,
	type MoSwapRead,
	type MoSyncIntent,
	type UpsertInput
} from '@modules/finished-goods/application/ports/mo-swap-unit-of-work.port'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import type { MoSwapCandidate, MoSwapPlan, MoSwapSnapshot } from '@modules/finished-goods/domain/models/mo-swap-plan'
import { guardInventoryAuditWrites } from '@modules/inventory/infrastructure/persistence/mongodb/repositories/inventory-audit-write-guard'
import {
	MoInventoryAudit,
	type MoInventoryAuditModel
} from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema'
import {
	InventoryAuditWriteGuard,
	type InventoryAuditWriteGuardModel
} from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-closure.schema'
import { ManufacturingOrder, type ManufacturingOrderModel } from '@modules/order/schemas/manufacturing-order.schema'
import { FinishedGoodsEpcMatch, type FinishedGoodsEpcMatchModel } from '../schemas/epc-match.schema'
import {
	FinishedGoodsEpc,
	type FinishedGoodsEpcDocument,
	type FinishedGoodsEpcModel
} from '../schemas/finished-goods-epc.schema'
import { MoSyncOutbox } from '../schemas/mo-sync-outbox.schema'

@Injectable()
export class MoSwapUnitOfWorkRepository implements IMoSwapUnitOfWork {
	constructor(
		@InjectTransactionHost(DATA_WAREHOUSE_CONNECTION)
		private readonly txHost: TransactionHost<TransactionalAdapterMongoose>,
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly epc: FinishedGoodsEpcModel,
		@InjectModel(FinishedGoodsEpcMatch.name, DATA_WAREHOUSE_CONNECTION)
		private readonly match: FinishedGoodsEpcMatchModel,
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly order: ManufacturingOrderModel,
		@InjectModel(MoInventoryAudit.name, DATA_WAREHOUSE_CONNECTION)
		private readonly audit: MoInventoryAuditModel,
		@InjectModel(MoSyncOutbox.name, DATA_WAREHOUSE_CONNECTION)
		private readonly outbox: Model<MoSyncOutbox>,
		@InjectModel(InventoryAuditWriteGuard.name, DATA_WAREHOUSE_CONNECTION)
		private readonly writeGuard: InventoryAuditWriteGuardModel
	) {}

	/**
	 * @description Đọc snapshot các EPC đang quét thuộc những MO nguồn để chuẩn bị đổi MO.
	 * @param input
	 * @returns
	 */
	async loadExchange(input: ExchangeInput): Promise<MoSwapRead> {
		return this.loadSnapshot(
			{
				scannable: true,
				deleted: false,
				status: FinishedGoodsEpcStatus.SCANNING,
				inbound_device_sn: input.deviceSerialNumber,
				mo_no: { $in: input.sourceMos },
				epc: { $regex: VALID_EPC_PATTERN }
			},
			input.targetMo
		)
	}

	/**
	 * @description Đọc tối đa số EPC phù hợp tiêu chí quét để chuẩn bị cập nhật thông tin match.
	 * @param input
	 * @returns
	 */
	async loadUpsert(input: UpsertInput): Promise<MoSwapRead> {
		const filter = MongoQueryBuilder.from({
			scannable: true,
			deleted: false,
			mo_no: input.sourceMo,
			size_numcode: input.sizeNumber,
			inbound_device_sn: input.deviceSerialNumber,
			status: FinishedGoodsEpcStatus.SCANNING,
			previous_status: input.previousStatus
		})
			.whereFieldsAreEqual('scannable', 'deleted', 'mo_no', 'size_numcode', 'inbound_device_sn', 'status')
			.when(!input.previousStatus, (builder) => builder.whereFieldIsNull('previous_status'))
			.when(Object.values(FinishedGoodsEpcStatus).includes(input.previousStatus), (builder) =>
				builder.whereEqual('previous_status', input.previousStatus)
			)
			.build()
		filter.epc = { $regex: VALID_EPC_PATTERN }
		return this.loadSnapshot(filter, input.targetMo, input.quantity)
	}

	/**
	 * @description Đọc EPC, match, MO và audit tháng từ cùng snapshot trên Mongo primary.
	 * @param filter
	 * @param targetMo
	 * @param limit
	 * @returns
	 */
	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION, Propagation.RequiresNew, {
		readConcern: { level: 'snapshot' },
		readPreference: 'primary'
	})
	private async loadSnapshot(
		filter: FilterQuery<FinishedGoodsEpcDocument>,
		targetMo: string,
		limit?: number
	): Promise<MoSwapRead> {
		const session = this.txHost.tx
		const query = this.epc
			.find(filter)
			.select('epc mo_no factory_shoes_style color_sn size_numcode status previous_status revision -_id')
			.read('primary')
			.session(session)
		if (limit !== undefined && limit > 0) query.limit(limit)
		const candidates = limit === 0 ? [] : await query.lean<MoSwapCandidate[]>().exec()
		const epcs = candidates.map(({ epc }) => epc)
		const mos = [...new Set([targetMo, ...candidates.map(({ mo_no }) => mo_no)])]
		const yearMonth = format(new Date(), 'yyyy-MM')
		const matches = await this.match
			.find({ epc: { $in: epcs } })
			.select('epc mo_no revision -_id')
			.read('primary')
			.session(session)
			.lean<MoSwapSnapshot['matches']>()
			.exec()
		const orders = await this.order
			.find({ mo_no: { $in: mos } })
			.select('mo_no revision size_ledger -_id')
			.read('primary')
			.session(session)
			.lean<MoSwapSnapshot['orders']>()
			.exec()
		const audits = await this.audit
			.find({ mo_no: { $in: mos }, year_month: yearMonth })
			.select('mo_no year_month revision size_ledger -_id')
			.read('primary')
			.session(session)
			.lean<MoSwapSnapshot['audit']['records']>()
			.exec()
		return {
			candidates,
			snapshot: { epcs: candidates, matches, orders, audit: { year_month: yearMonth, records: audits } }
		}
	}

	/**
	 * @description Kiểm tra plan và ghi dữ liệu cùng outbox; chuyển xung đột ghi thành lỗi có thể retry.
	 * @param plan
	 * @param intent
	 */
	async commit(plan: MoSwapPlan, intent: MoSyncIntent): Promise<void> {
		if (!plan.orders.some(({ mo_no }) => mo_no === plan.target_mo))
			throw new Error('MO swap plan is missing the target order')
		const ledgerSizes = [...plan.ledger, ...plan.audit.flatMap(({ defaults, ledger }) => [...defaults, ...ledger])]
		if (ledgerSizes.some(({ size_numcode }) => !size_numcode || size_numcode.startsWith('$')))
			throw new Error('Invalid MO swap ledger size')

		try {
			await this.commitInTransaction(plan, intent)
		} catch (error) {
			if (error instanceof mongo.MongoServerError && error.code === 112) throw new MoSwapConcurrencyException()
			throw error
		}
	}

	/**
	 * @description Ghi các thay đổi và intent đồng bộ nguyên tử, có kiểm tra revision của snapshot.
	 * @param plan
	 * @param intent
	 */
	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION, Propagation.RequiresNew)
	private async commitInTransaction(plan: MoSwapPlan, intent: MoSyncIntent): Promise<void> {
		const session = this.txHost.tx
		const months = [...new Set(plan.audit.map((change) => change.year_month))]
		await guardInventoryAuditWrites(
			this.writeGuard,
			session,
			months,
			plan.audit.map((change) => change.mo_no)
		)
		for (const change of plan.epc_changes) {
			const result = await this.epc.updateOne(
				{ epc: change.epc, ...this.revisionFilter(change.expected_revision) },
				{ $set: change.set, $inc: { revision: 1 } },
				{ session }
			)
			if (result.matchedCount !== 1) throw new MoSwapConcurrencyException()
		}

		for (const change of plan.match_changes) {
			if (!change.set) continue
			if (change.expected_revision === null) {
				try {
					await this.match.create([{ epc: change.epc, ...change.set, revision: 1 }], { session })
				} catch (error) {
					if (this.isDuplicateKey(error, ['epc'])) throw new MoSwapConcurrencyException()
					throw error
				}
				continue
			}
			const result = await this.match.updateOne(
				{ epc: change.epc, ...this.revisionFilter(change.expected_revision) },
				{ $set: change.set, $inc: { revision: 1 } },
				{ session }
			)
			if (result.matchedCount !== 1) throw new MoSwapConcurrencyException()
		}

		for (const order of plan.orders) {
			const increments: Record<string, number> = { revision: 1 }
			const orderDeltas = plan.ledger.filter(({ mo_no }) => mo_no === order.mo_no)
			for (const delta of orderDeltas) {
				if (delta.stocked_in_qty)
					increments[`size_ledger.${delta.size_numcode}.stocked_in_qty`] = delta.stocked_in_qty
				if (delta.shipped_out_qty)
					increments[`size_ledger.${delta.size_numcode}.shipped_out_qty`] = delta.shipped_out_qty
			}
			const result = await this.order.updateOne(
				{ mo_no: order.mo_no, ...this.revisionFilter(order.revision ?? 0) },
				orderDeltas.some(({ size_numcode }) => size_numcode.includes('.'))
					? [
							{
								$set: {
									size_ledger: incrementSizeLedger(
										Object.fromEntries(Object.entries(increments).filter(([field]) => field !== 'revision'))
									),
									revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] }
								}
							}
						]
					: { $inc: increments },
				{ session }
			)
			if (result.matchedCount !== 1) throw new MoSwapConcurrencyException()
		}

		for (const change of plan.audit) await this.writeAudit(change)

		let counter: { sequence: unknown } | null
		try {
			counter = await this.outbox
				.findOneAndUpdate(
					{ _id: 'counter' },
					{ $inc: { sequence: mongo.Long.ONE }, $setOnInsert: { type: 'counter' } },
					{ session, upsert: true, new: true, setDefaultsOnInsert: false }
				)
				.lean()
				.exec()
		} catch (error) {
			if (this.isDuplicateKey(error, ['_id'])) throw new MoSwapConcurrencyException()
			throw error
		}
		if (!counter) throw new Error('Failed to allocate MO sync sequence')
		await this.outbox.create([{ _id: intent.operation_id, type: 'intent', sequence: counter.sequence, ...intent }], {
			session
		})
	}

	/** Tạo điều kiện CAS, coi revision chưa tồn tại tương đương revision ban đầu bằng không. */
	private revisionFilter(revision: number): { revision: number } | { $or: Array<Record<string, unknown>> } {
		if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Invalid MO swap revision')
		return revision === 0 ? { $or: [{ revision: 0 }, { revision: { $exists: false } }] } : { revision }
	}

	/** Chỉ nhận diện lỗi trùng khóa trên đúng tập trường dự kiến. */
	private isDuplicateKey(error: unknown, keys: string[]): boolean {
		if (!(error instanceof mongo.MongoServerError) || error.code !== 11000) return false
		const pattern = error.keyPattern
		return !!pattern && Object.keys(pattern).length === keys.length && keys.every((key) => pattern[key] === 1)
	}

	/** Tạo hoặc cập nhật audit tháng trong transaction đang ghi SwapPlan. */
	private async writeAudit(change: MoSwapPlan['audit'][number]): Promise<void> {
		const session = this.txHost.tx
		const increments: Record<string, number> = { revision: 1 }
		for (const delta of change.ledger) {
			if (delta.stocked_in_qty) increments[`size_ledger.${delta.size_numcode}.stocked_in_qty`] = delta.stocked_in_qty
			if (delta.shipped_out_qty)
				increments[`size_ledger.${delta.size_numcode}.shipped_out_qty`] = delta.shipped_out_qty
		}
		const defaults: Record<string, number> = {}
		for (const { size_numcode, ...values } of change.defaults)
			for (const [field, value] of Object.entries(values)) defaults[`size_ledger.${size_numcode}.${field}`] = value

		if (change.revision === null) {
			const sizeLedger: Record<string, Record<string, number>> = {}
			for (const { size_numcode, ...values } of change.defaults) sizeLedger[size_numcode] = { ...values }
			for (const delta of change.ledger) {
				const size = (sizeLedger[delta.size_numcode] ??= {})
				if (delta.stocked_in_qty) size.stocked_in_qty = delta.stocked_in_qty
				if (delta.shipped_out_qty) size.shipped_out_qty = delta.shipped_out_qty
			}
			try {
				await this.audit.create(
					[
						{
							mo_no: change.mo_no,
							year_month: change.year_month,
							inventory_closure_status: 'pending',
							size_ledger: sizeLedger,
							revision: 1
						}
					],
					{ session }
				)
			} catch (error) {
				if (this.isDuplicateKey(error, ['year_month', 'mo_no'])) throw new MoSwapConcurrencyException()
				throw error
			}
			return
		}

		let ledger: string | Record<string, unknown> = '$size_ledger'
		const usePipeline =
			change.defaults.length > 0 || change.ledger.some(({ size_numcode }) => size_numcode.includes('.'))
		if (usePipeline) {
			for (const { size_numcode, ...values } of change.defaults)
				ledger = setLiteralField(ledger, size_numcode, (previous) => ({
					$mergeObjects: [{ $ifNull: [previous, {}] }, { $literal: values }]
				}))
			ledger = incrementSizeLedger(
				Object.fromEntries(Object.entries(increments).filter(([field]) => field !== 'revision')),
				ledger
			)
		}
		const result = await this.audit.updateOne(
			{ mo_no: change.mo_no, year_month: change.year_month, ...this.revisionFilter(change.revision) },
			usePipeline
				? [{ $set: { size_ledger: ledger, revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] } } }]
				: { $set: defaults, $inc: increments },
			{ session }
		)
		if (result.matchedCount !== 1) throw new MoSwapConcurrencyException()
	}
}
