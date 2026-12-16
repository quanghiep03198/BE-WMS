import { TransactionHost } from '@nestjs-cls/transactional'

import { MO_SYNC_LOCK_RESOURCE } from '../../mo-sync-lock'
import { FinishedGoodsAuditRepository } from '../finished-goods-audit.repository'

describe('FinishedGoodsAuditRepository', () => {
	afterEach(() => jest.restoreAllMocks())

	const cdcChange = {
		epc: 'EPC-1',
		mo_no: 'MO-1',
		size_numcode: '09',
		source_mo_no: 'MO-1',
		source_mo_no_actual: 'MO-1',
		source_size_numcode: '08/09'
	}

	it('detects CDC events whose captured source snapshot is no longer current', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const query = jest.fn().mockResolvedValue([{ is_current: 0 }])
		const repository = new FinishedGoodsAuditRepository({ tx: { query } } as never)
		const source = [
			{
				epc: cdcChange.epc,
				source_mo_no: cdcChange.source_mo_no,
				source_mo_no_actual: cdcChange.source_mo_no_actual,
				source_size_numcode: cdcChange.source_size_numcode
			}
		]

		await expect(repository.isCdcSnapshotCurrent(source)).resolves.toBe(false)
		expect(query).toHaveBeenCalledTimes(1)
		expect(query.mock.calls[0][0]).toContain('source.EPC_Code = captured.epc')
		expect(query.mock.calls[0][0]).toContain('captured.source_size_numcode')
		expect(JSON.parse(query.mock.calls[0][1][0])).toEqual(source)
	})

	it('serializes CDC history updates and ignores stale source snapshots', async () => {
		const withTransaction = jest.fn((_propagation: unknown, _options: unknown, fn: () => unknown) => fn())
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({ withTransaction } as never)
		const query = jest
			.fn()
			.mockResolvedValueOnce([{ result: 0 }])
			.mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({ tx: { query } } as never)
		const changes = [cdcChange]

		await repository.updateCdcMoHistory(changes)

		expect(withTransaction).toHaveBeenCalledTimes(1)
		expect(query).toHaveBeenCalledTimes(3)
		expect(query.mock.calls[0][0]).toContain('sp_getapplock')
		expect(query.mock.calls[0][0]).toContain("@LockOwner = 'Transaction'")
		expect(query.mock.calls[0][1]).toEqual([MO_SYNC_LOCK_RESOURCE])
		expect(query.mock.calls[1][0]).toContain('dv_InvRFIDrecorddet')
		expect(query.mock.calls[2][0]).toContain('dv_InvRFIDrecorddet_backup_Daily')
		for (const [sql, params] of query.mock.calls.slice(1)) {
			expect(sql).toContain('captured.epc = source.EPC_Code')
			expect(sql).toContain("NULLIF(source.mo_no_actual, '')")
			expect(sql).toMatch(/ISNULL\(source\.size_numcode, ''\) = ISNULL\(captured\.source_size_numcode, ''\)/)
			expect(JSON.parse(params[0])).toEqual(changes)
		}
	})

	it('propagates failure of the second CDC history update', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const error = new Error('test SQL failure')
		const query = jest
			.fn()
			.mockResolvedValueOnce([{ result: 0 }])
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(error)
		const repository = new FinishedGoodsAuditRepository({ tx: { query } } as never)

		await expect(repository.updateCdcMoHistory([cdcChange])).rejects.toBe(error)
	})

	it('uses the last captured change when an EPC occurs more than once in a CDC history batch', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const query = jest
			.fn()
			.mockResolvedValueOnce([{ result: 0 }])
			.mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({ tx: { query } } as never)
		const changes = [
			{ ...cdcChange, mo_no: 'MO-1', size_numcode: '08', source_mo_no: 'MO-1', source_mo_no_actual: '' },
			{ ...cdcChange, epc: 'EPC-2', mo_no: 'MO-2', size_numcode: '09', source_mo_no: 'MO-2' },
			{ ...cdcChange, mo_no: 'MO-3', size_numcode: '10', source_mo_no: 'MO-3', source_mo_no_actual: '' }
		]

		await repository.updateCdcMoHistory(changes)

		for (const [, params] of query.mock.calls.slice(1)) {
			expect(JSON.parse(params[0])).toEqual([changes[2], changes[1]])
		}
	})

	it('does not rewrite SQL history when the captured MO and size already match', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const query = jest
			.fn()
			.mockResolvedValueOnce([{ result: 0 }])
			.mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({ tx: { query } } as never)

		await repository.updateCdcMoHistory([cdcChange])

		for (const [sql] of query.mock.calls.slice(1)) {
			expect(sql).toMatch(/source\.mo_no_actual[\s\S]*captured\.mo_no/)
			expect(sql).toMatch(/ISNULL\(source\.size_numcode, ''\) = ISNULL\(captured\.source_size_numcode, ''\)/)
			expect(sql).toMatch(/target\.size_code[\s\S]*captured\.size_numcode/)
		}
	})

	it('does not write history when the shared SQL lock cannot be acquired', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const query = jest.fn().mockResolvedValue([{ result: -1 }])
		const repository = new FinishedGoodsAuditRepository({ tx: { query } } as never)

		await expect(repository.updateCdcMoHistory([cdcChange])).rejects.toThrow('Unable to acquire MO sync lock')
		expect(query).toHaveBeenCalledTimes(1)
	})

	it('can exchange back to the original MO after a previous exchange', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const query = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({ tx: { query, getRepository: () => ({ query }) } } as never)

		await repository.exchangeManufacturingOrder([{ epc: 'EPC-1', sync_id: 'marker-2' }], 'MO-A')

		expect(query.mock.calls[0][0]).toMatch(
			/ISNULL\(NULLIF\(target\.mo_no_actual,\s*''\),\s*target\.mo_no\)\s*<>\s*@1/
		)
		expect(query.mock.calls[0][1][1]).toBe('MO-A')
	})

	it('matches the SQL exchange to the EPC_Code column', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const query = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({ tx: { query, getRepository: () => ({ query }) } } as never)

		await repository.exchangeManufacturingOrder([{ epc: 'EPC-1', sync_id: 'marker-1' }], 'MO-1')

		expect(query.mock.calls[0][0]).toContain('target.EPC_Code = source.epc')
		expect(JSON.parse(query.mock.calls[0][1][0])).toEqual([{ epc: 'EPC-1', sync_id: 'marker-1' }])
	})

	it('preserves the original MO when an exchange is written', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const query = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({ tx: { query, getRepository: () => ({ query }) } } as never)

		await repository.exchangeManufacturingOrder([{ epc: 'E1', sync_id: 'marker-1' }], 'MO2')

		expect(query.mock.calls[0][0]).toMatch(/SET\s+mo_no_actual\s*=\s*@1/)
		expect(query.mock.calls[0][0]).not.toMatch(/SET\s+(?:target\.)?mo_no\s*=/)
		expect(query.mock.calls[0][1][1]).toBe('MO2')
	})

	it('updates both history tables in the active exchange transaction', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const query = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({ tx: { query, getRepository: () => ({ query }) } } as never)

		await repository.exchangeManufacturingOrder([{ epc: 'EPC-1', sync_id: 'marker-1' }], 'MO-B')

		expect(query).toHaveBeenCalledTimes(3)
		expect(query.mock.calls[1][0]).toContain('dv_InvRFIDrecorddet')
		expect(query.mock.calls[2][0]).toContain('dv_InvRFIDrecorddet_backup_Daily')
		expect(JSON.parse(query.mock.calls[1][1][0])).toEqual([{ epc: 'EPC-1' }])
	})

	it('updates both history tables in the active upsert transaction', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const query = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({ tx: { query } } as never)
		const payload = [
			{
				epc: 'EPC-1',
				sync_id: 'marker-1',
				mo_no: 'MO-B',
				mat_code: 'material',
				brand_name: 'brand',
				mo_noseq: '001',
				or_no: 'order',
				or_cust_po: 'purchase-order',
				factory_shoes_style: 'style',
				cust_shoes_style: 'customer',
				color_sn: 'color',
				factory_code_produce: 'factory',
				size_code: 'size',
				size_numcode: '09',
				size_sumqty: 1,
				size_qty: 1,
				remark: 'test'
			}
		]

		await repository.upsertEpcsMatch(payload, false)

		expect(query).toHaveBeenCalledTimes(3)
		expect(query.mock.calls[1][0]).toContain('dv_InvRFIDrecorddet')
		expect(query.mock.calls[2][0]).toContain('dv_InvRFIDrecorddet_backup_Daily')
	})

	it('does not change history when the third-party upsert is insert-only', async () => {
		jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
			withTransaction: (_propagation: unknown, _options: unknown, fn: () => unknown) => fn()
		} as never)
		const query = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({ tx: { query } } as never)
		const payload = [
			{
				epc: 'EPC-1',
				sync_id: 'marker-1',
				mo_no: 'MO-B',
				mat_code: 'material',
				brand_name: 'brand',
				mo_noseq: '001',
				or_no: 'order',
				or_cust_po: 'purchase-order',
				factory_shoes_style: 'style',
				cust_shoes_style: 'customer',
				color_sn: 'color',
				factory_code_produce: 'factory',
				size_code: 'size',
				size_numcode: '09',
				size_sumqty: 1,
				size_qty: 1,
				remark: 'test'
			}
		]

		await repository.upsertEpcsMatch(payload, true)

		expect(query).toHaveBeenCalledTimes(1)
		expect(query.mock.calls[0][1][1]).toBe(1)
	})

	it('writes an upsert with the original MO preserved and the target MO and size applied', async () => {
		const query = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({} as never)
		const payload = [
			{
				epc: 'EPC-1',
				sync_id: 'marker-1',
				mo_no: 'MO-B',
				mat_code: 'material',
				brand_name: 'brand',
				mo_noseq: '001',
				or_no: 'order',
				or_cust_po: 'purchase-order',
				factory_shoes_style: 'style',
				cust_shoes_style: 'customer',
				color_sn: 'color',
				factory_code_produce: 'factory',
				size_code: 'size',
				size_numcode: '09',
				size_sumqty: 1,
				size_qty: 1,
				remark: 'test'
			}
		]

		await repository.applyMoSyncIntent(
			{ operation_id: 'op-1', kind: 'upsert', payload, history_sizes: [{ epc: 'EPC-1', size_numcode: '09' }] },
			{ query } as never
		)

		expect(query).toHaveBeenCalledTimes(3)
		const [sql, parameters] = query.mock.calls[0]
		expect(sql).toMatch(/target\.mo_no_actual\s*=\s*source\.mo_no/)
		expect(sql).toMatch(/target\.size_numcode\s*=\s*source\.size_numcode/)
		expect(sql.slice(sql.indexOf('WHEN MATCHED'), sql.indexOf('WHEN NOT MATCHED'))).not.toMatch(
			/target\.mo_no\s*=\s*source\.mo_no/
		)
		expect(sql).toMatch(/target\.sync_id/)
		expect(JSON.parse(parameters[0])[0]).toMatchObject({ epc: 'EPC-1', sync_id: 'marker-1', size_numcode: '09' })
		expect(parameters[1]).toBe(0)
		expect(query.mock.calls[1][0]).toContain('dv_InvRFIDrecorddet')
		expect(query.mock.calls[2][0]).toContain('dv_InvRFIDrecorddet_backup_Daily')
		for (const [sql, params] of query.mock.calls.slice(1)) {
			expect(sql).toContain('target.size_code = selected.size_numcode')
			expect(JSON.parse(params[0])).toEqual([{ epc: 'EPC-1', size_numcode: '09' }])
		}
	})

	it('uses each exchange marker and updates both history tables using the same runner', async () => {
		const query = jest.fn().mockResolvedValue(undefined)
		const repository = new FinishedGoodsAuditRepository({} as never)

		await repository.applyMoSyncIntent(
			{
				operation_id: 'op-2',
				kind: 'exchange',
				target_mo: 'MO-B',
				history_sizes: [{ epc: 'EPC-1', size_numcode: '09' }],
				epcs: [{ epc: 'EPC-1', sync_id: 'marker-2' }]
			},
			{ query } as never
		)

		expect(query).toHaveBeenCalledTimes(3)
		expect(query.mock.calls[0][0]).toMatch(/target\.sync_id/)
		expect(query.mock.calls[0][0]).not.toMatch(
			/ISNULL\(NULLIF\(target\.mo_no_actual,\s*''\),\s*target\.mo_no\)\s*<>\s*@1/
		)
		expect(JSON.parse(query.mock.calls[0][1][0])).toEqual([{ epc: 'EPC-1', sync_id: 'marker-2' }])
		expect(query.mock.calls[0][1][1]).toBe('MO-B')
		expect(query.mock.calls[1][0]).toContain('dv_InvRFIDrecorddet')
		expect(query.mock.calls[2][0]).toContain('dv_InvRFIDrecorddet_backup_Daily')
		for (const [sql, params] of query.mock.calls.slice(1)) {
			expect(sql).toContain('target.size_code = selected.size_numcode')
			expect(JSON.parse(params[0])).toEqual([{ epc: 'EPC-1', size_numcode: '09' }])
		}
	})

	it('rejects an intent with missing history sizes before issuing SQL', async () => {
		const query = jest.fn()
		const repository = new FinishedGoodsAuditRepository({} as never)

		await expect(
			repository.applyMoSyncIntent(
				{
					operation_id: 'op',
					kind: 'exchange',
					target_mo: 'MO-B',
					epcs: [{ epc: 'EPC-1', sync_id: 'marker' }],
					history_sizes: []
				},
				{ query } as never
			)
		).rejects.toThrow('MO sync history sizes do not match the intent')
		expect(query).not.toHaveBeenCalled()
	})
})
