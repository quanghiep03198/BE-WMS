import { TransactionHost } from '@nestjs-cls/transactional'
import { ConflictException } from '@nestjs/common'
import { format, subMonths } from 'date-fns'
import mongoose from 'mongoose'
import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { networkInterfaces } from 'node:os'

import { InventoryAuditRepository } from '@modules/inventory/infrastructure/persistence/mongodb/repositories/inventory-audit.repository'
import { MoInventoryAuditSchema } from '@modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema'

describe('supplemental inventory on local MongoDB', () => {
	it.each(['07', '07.5'])(
		'persists size %s without changing other sizes',
		async (size) => {
			const connection = await mongoose
				.createConnection('mongodb://127.0.0.1:27017/data_warehouse_test?directConnection=true', {
					autoCreate: false,
					autoIndex: false,
					serverSelectionTimeoutMS: 3000
				})
				.asPromise()
			try {
				if (connection.name !== 'data_warehouse_test' || connection.getClient().options.credentials)
					throw new Error('Unsafe test database or user')
				const hello = await connection.db.admin().command({ hello: 1 })
				const localAddresses = new Set([
					'127.0.0.1',
					'::1',
					...Object.values(networkInterfaces())
						.flat()
						.filter(Boolean)
						.map(({ address }) => address)
				])
				if (!hello.setName || !hello.hosts?.length || !hello.isWritablePrimary)
					throw new Error('Expected local primary')
				for (const member of [...hello.hosts, ...(hello.passives ?? []), ...(hello.arbiters ?? [])]) {
					const addresses = await lookup(member.replace(/:\d+$/, ''), { all: true })
					if (addresses.some(({ address }) => !localAddresses.has(address)))
						throw new Error('Non-local replica member')
				}

				connection.model('StorageLocation', new mongoose.Schema({ name: String }))
				const Audit = connection.model('MoInventoryAudit', MoInventoryAuditSchema)
				const session = await connection.startSession()
				try {
					session.startTransaction()
					jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
						withTransaction: (_propagation: unknown, _options: unknown, callback: () => unknown) => callback()
					} as never)
					const control = {
						findOne: jest.fn().mockReturnValue({ session: () => ({ lean: () => ({ exec: async () => null }) }) })
					}
					const snapshot = {
						findOne: jest.fn().mockReturnValue({ session: () => ({ lean: () => ({ exec: async () => null }) }) })
					}
					const repository = new InventoryAuditRepository(
						{ tx: session } as never,
						Audit as never,
						{} as never,
						{} as never,
						{} as never,
						{} as never,
						control as never,
						snapshot as never,
						{} as never,
						{ bulkWrite: jest.fn().mockResolvedValue(undefined) } as never
					)
					const mo = `TEST-${randomUUID()}`
					const month = format(new Date(), 'yyyy-MM')
					const user = new mongoose.Types.ObjectId()
					const initial = {
						order_qty: 10,
						beginning_inventory_qty: 0,
						stocked_in_qty: 3,
						shipped_out_qty: 1,
						supplemental_stocked_in_qty: 0,
						supplemental_shipped_out_qty: 0
					}
					await Audit.create(
						[
							{
								mo_no: mo,
								year_month: month,
								inventory_closure_status: 'pending',
								revision: 0,
								size_ledger: { '07': initial, '07.5': initial }
							}
						],
						{ session }
					)

					await repository.saveSupplementalQty(
						{ mo_no: mo, year_month: month },
						{
							[`size_ledger.${size}.supplemental_stocked_in_qty`]: 2,
							[`size_ledger.${size}.supplemental_shipped_out_qty`]: 1
						},
						user
					)

					const saved = await Audit.collection.findOne({ mo_no: mo, year_month: month }, { session })
					expect(saved.size_ledger[size]).toMatchObject({
						...initial,
						supplemental_stocked_in_qty: 2,
						supplemental_shipped_out_qty: 1
					})
					expect(saved.size_ledger[size === '07' ? '07.5' : '07']).toMatchObject(initial)
					expect(saved.revision).toBe(1)
					expect(saved.updated_by).toEqual(user)

					await Audit.collection.updateOne(
						{ mo_no: mo, year_month: month },
						{ $set: { inventory_closure_status: 'completed' } },
						{ session }
					)
					await expect(
						repository.saveSupplementalQty(
							{ mo_no: mo, year_month: month },
							{ [`size_ledger.${size}.supplemental_stocked_in_qty`]: 4 },
							user
						)
					).rejects.toBeInstanceOf(ConflictException)
					expect(
						(await Audit.collection.findOne({ mo_no: mo, year_month: month }, { session })).size_ledger[size]
							.supplemental_stocked_in_qty
					).toBe(2)

					const previousMonth = format(subMonths(new Date(), 1), 'yyyy-MM')
					control.findOne.mockReturnValue({
						session: () => ({ lean: () => ({ exec: async () => ({ rollback_month: previousMonth }) }) })
					})
					snapshot.findOne.mockReturnValue({
						session: () => ({
							lean: () => ({
								exec: async () => ({ size_ledger: { '07': initial, '07.5': initial }, storage_locations: [] })
							})
						})
					})
					const rollbackMo = `TEST-${randomUUID()}`
					await repository.saveSupplementalQty(
						{ mo_no: rollbackMo, year_month: month },
						{ [`size_ledger.${size}.supplemental_stocked_in_qty`]: 4 },
						user
					)
					const restored = await Audit.collection.findOne({ mo_no: rollbackMo, year_month: month }, { session })
					expect(restored.size_ledger[size]).toMatchObject({
						order_qty: 10,
						stocked_in_qty: 0,
						supplemental_stocked_in_qty: 4
					})
					expect(restored.size_ledger[size === '07' ? '07.5' : '07']).toMatchObject({
						order_qty: 10,
						stocked_in_qty: 0,
						supplemental_stocked_in_qty: 0
					})
					expect(restored.supplemental_edit_fields[size].supplemental_stocked_in_qty).toBe(true)
					expect(restored.inventory_closure_status).toBe('pending')
					expect(restored.revision).toBe(1)
				} finally {
					jest.restoreAllMocks()
					if (session.inTransaction()) await session.abortTransaction()
					await session.endSession()
				}
			} finally {
				await connection.close()
			}
		},
		30000
	)
})
