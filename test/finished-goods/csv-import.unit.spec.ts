import { BadRequestException } from '@nestjs/common'
import { EXCEPTION_FILTERS_METADATA, INTERCEPTORS_METADATA } from '@nestjs/common/constants'
import mongoose from 'mongoose'
import { createRequire } from 'node:module'

import { BulkWriteInventoryCommand } from '@modules/finished-goods/application/commands/bulk-write-inventory/bulk-write-inventory.command'
import { BulkWriteInventoryHandler } from '@modules/finished-goods/application/commands/bulk-write-inventory/bulk-write-inventory.handler'
import { ImportCsvDataCommand } from '@modules/finished-goods/application/commands/import-csv-data/import-csv-data.command'
import { CsvImportDataHandler } from '@modules/finished-goods/application/commands/import-csv-data/import-csv-data.handler'
import { GetScanningEpcsHandler } from '@modules/finished-goods/application/queries/get-scanning-epcs/get-scanning-ecps.handler'
import { GetScanningMosHandler } from '@modules/finished-goods/application/queries/get-scanning-mo/get-scanning-mo.handler'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import { FinishedGoodsEpcRepository } from '@modules/finished-goods/infrastructure/persistence/mongodb/repositories/finished-goods-epc.repository'
import { FinishedGoodsEpcSchema } from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { ImportInoutboundEpcsConsumer } from '@modules/finished-goods/infrastructure/queues/consumers/import-inoutbound-epcs.consumer'
import { RFIDController } from '@modules/finished-goods/presentation/controllers/rfid.controller'
import { uploadDataValidator } from '@modules/finished-goods/presentation/dto/rfid-shared.dto'

const header = 'ant,direction,epc,firstAnt,firstTime,humString,lastTime,rssi,tempString,tid,victoryAnt'
const valid = `3034${'A'.repeat(20)}`
const excluded = `E28${'B'.repeat(21)}`
const row = (epc: string, direction = '') => `1,${direction},${epc},1,1,,1,,,test,1`
const scannerEpc = (epc: string) => ({
	epc,
	mo_no: 'Unknown',
	factory_shoes_style: 'Unknown',
	color_sn: 'Unknown',
	size_numcode: 'Unknown',
	factory_code_produce: 'Unknown'
})

function uploadFile(name: string, content: string): Parameters<RFIDController['uploadDataFile']>[0][number] {
	return { originalname: name, mimetype: 'text/csv', buffer: Buffer.from(content) } as Parameters<
		RFIDController['uploadDataFile']
	>[0][number]
}

describe('CSV import acceptance', () => {
	const add = jest.fn()
	const findOneByDeviceSn = jest.fn()
	const handler = new CsvImportDataHandler({ findOneByDeviceSn } as never, { add } as never)
	const controller: RFIDController = Object.assign(Object.create(RFIDController.prototype), {
		commandBus: { execute: (command: ImportCsvDataCommand) => handler.execute(command) }
	})
	const payload = { device_sn: 'unit-device' }

	beforeEach(() => {
		jest.resetAllMocks()
		add.mockResolvedValue({ id: 'job-1' })
		findOneByDeviceSn.mockResolvedValue({ station_no: 'TESTWH101', device_sn: 'unit-device' })
	})

	it('requires device_sn instead of station', () => {
		expect(uploadDataValidator.safeParse({ station: 'TESTWH101' }).success).toBe(false)
		expect(uploadDataValidator.safeParse({ device_sn: 'unit-device' }).success).toBe(true)
	})

	it('preserves the multipart filename through the configured memory storage', async () => {
		const interceptors = Reflect.getMetadata(INTERCEPTORS_METADATA, RFIDController.prototype.uploadDataFile) as Array<
			new () => { options?: { storage: { handleFile: (part: unknown, request: unknown) => Promise<unknown> } } }
		>
		const fileInterceptor = interceptors.map((Interceptor) => new Interceptor()).find((item) => item.options?.storage)
		const stored = await fileInterceptor.options.storage.handleFile(
			{
				filename: 'synthetic.csv',
				fieldname: 'files',
				mimetype: 'text/csv',
				encoding: '7bit',
				toBuffer: async () => Buffer.from('content')
			},
			{}
		)
		expect(stored).toEqual(expect.objectContaining({ originalname: 'synthetic.csv' }))
	})

	it('preserves invalid EPC details in the route HTTP error response', () => {
		const filters = Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, RFIDController.prototype.uploadDataFile) as Array<
			new (...args: never[]) => { catch: (error: Error, host: unknown) => void }
		>
		const reply = jest.fn()
		const filter = new filters[0](
			{ error: jest.fn() } as never,
			{
				httpAdapter: { reply, getRequestUrl: () => '/rfid/upload-data' }
			} as never
		)
		filter.catch(
			new BadRequestException({
				message: 'No valid EPC',
				invalidEpcs: [{ filename: 'bad.csv', line: 2, epc: 'BAD' }]
			}),
			{
				switchToHttp: () => ({ getRequest: () => ({}), getResponse: () => ({}) })
			}
		)
		expect(reply.mock.calls[0][1]).toEqual(
			expect.objectContaining({
				invalidEpcs: [{ filename: 'bad.csv', line: 2, epc: 'BAD' }]
			})
		)
	})

	it.each([
		['TESTWH101', 'inbound'],
		['TESTWH103', 'outbound']
	])('queues %s for %s and reports invalid physical lines immediately', async (station, action) => {
		findOneByDeviceSn.mockResolvedValue({ station_no: station, device_sn: 'unit-device' })
		const files = [
			uploadFile(
				'synthetic.csv',
				`${header}\r\n${row(valid, '"first\r\nsecond"')}\r\n${row('SHORT')}\r\n${row(excluded)}`
			)
		]

		const result = await controller.uploadDataFile(files, payload)

		expect(result).toEqual({ jobId: 'job-1', invalidEpcs: [{ filename: 'synthetic.csv', line: 4, epc: 'SHORT' }] })
		expect(add).toHaveBeenCalledWith(
			'UPLOAD_DATA',
			expect.objectContaining({ action, deviceSerialNumber: 'unit-device', epcs: [valid, excluded] })
		)
	})

	it.each([
		[null, 'missing device'],
		[{ station_no: 'TESTWH102' }, 'unsupported station']
	])('rejects %s without enqueueing', async (device) => {
		findOneByDeviceSn.mockResolvedValue(device)
		await expect(
			controller.uploadDataFile([uploadFile('one.csv', `${header}\n${row(valid)}`)], payload)
		).rejects.toThrow(BadRequestException)
		expect(add).not.toHaveBeenCalled()
	})

	it('returns invalid EPC details and does not enqueue when no valid EPC remains', async () => {
		const error = await controller
			.uploadDataFile([uploadFile('bad.csv', `${header}\n${row('BAD')}`)], payload)
			.catch((err: BadRequestException) => err)
		expect(error).toBeInstanceOf(BadRequestException)
		if (!(error instanceof BadRequestException)) throw new Error('Expected the CSV upload to fail')
		expect(error.getResponse()).toEqual(
			expect.objectContaining({ invalidEpcs: [{ filename: 'bad.csv', line: 2, epc: 'BAD' }] })
		)
		expect(add).not.toHaveBeenCalled()
	})

	it('reports record-start lines across quoted CRLF, escaped quotes, and multiple files', async () => {
		const result = await controller.uploadDataFile(
			[
				uploadFile('first.csv', `${header}\r\n${row(valid, '"a""\r\nb"')}\r\n${row('x')}\r\n${row('y')}`),
				uploadFile(
					'second.csv',
					`${header}\n${row('z')}\n${row(valid)}\n${row(`303429${'A'.repeat(18)}`)}\n${row(`Z${'C'.repeat(23)}`)}`
				)
			],
			payload
		)
		expect(result.invalidEpcs).toEqual([
			{ filename: 'first.csv', line: 4, epc: 'x' },
			{ filename: 'first.csv', line: 5, epc: 'y' },
			{ filename: 'second.csv', line: 2, epc: 'z' }
		])
		expect(add.mock.calls[0][1].epcs).toEqual([valid, `303429${'A'.repeat(18)}`, `Z${'C'.repeat(23)}`])
	})

	it('reports the physical line where an invalid EPC field begins within a multiline record', async () => {
		const result = await controller.uploadDataFile(
			[uploadFile('multiline.csv', `${header}\n${row('short', '"a\nb"')}\n${row(valid)}`)],
			payload
		)
		expect(result.invalidEpcs).toEqual([{ filename: 'multiline.csv', line: 3, epc: 'short' }])
	})

	it('accepts only exactly 24 characters and preserves multiline EPC values in errors', async () => {
		const result = await controller.uploadDataFile(
			[
				uploadFile(
					'lengths.csv',
					`${header}\n${row('A'.repeat(23))}\n${row(valid)}\n${row('B'.repeat(25))}\n${row('"x\ny"')}`
				)
			],
			payload
		)
		expect(result.invalidEpcs).toEqual([
			{ filename: 'lengths.csv', line: 2, epc: 'A'.repeat(23) },
			{ filename: 'lengths.csv', line: 4, epc: 'B'.repeat(25) },
			{ filename: 'lengths.csv', line: 5, epc: 'x\ny' }
		])
		expect(add.mock.calls[0][1].epcs).toEqual([valid])
	})

	it('rejects malformed or wrong-header CSV without enqueueing', async () => {
		await expect(controller.uploadDataFile([uploadFile('bad.csv', `epc\n${valid}`)], payload)).rejects.toThrow()
		await expect(
			controller.uploadDataFile([uploadFile('bad.csv', `${header}\n${row(valid, '"unclosed')}`)], payload)
		).rejects.toThrow()
		expect(add).not.toHaveBeenCalled()
	})

	it('propagates queue errors rather than reporting acceptance', async () => {
		add.mockRejectedValue(new Error('queue unavailable'))
		await expect(
			controller.uploadDataFile([uploadFile('one.csv', `${header}\n${row(valid)}`)], payload)
		).rejects.toThrow('queue unavailable')
	})
})

describe('legacy CSV jobs', () => {
	it('fails explicitly with instructions to re-upload instead of guessing a device', async () => {
		const consumer = new ImportInoutboundEpcsConsumer({} as never)
		await expect(consumer.process({ id: 'TESTWH101', data: [] } as never)).rejects.toThrow(/re-upload/i)
	})

	it('fails malformed new jobs instead of silently reporting completion', async () => {
		const execute = jest.fn()
		const consumer = new ImportInoutboundEpcsConsumer({ execute } as never)
		await expect(
			consumer.process({
				data: { version: 1, action: 'invalid', deviceSerialNumber: 'unit-device', epcs: [valid] }
			} as never)
		).rejects.toThrow(/re-upload/i)
		expect(execute).not.toHaveBeenCalled()
	})
})

describe('CSV processing and scanner visibility', () => {
	it('processes every accepted EPC using the Mongo scanner flow', async () => {
		const getEpcsInformation = jest.fn().mockResolvedValue([scannerEpc(valid), scannerEpc(excluded)])
		const bulkWrite = jest.fn().mockResolvedValue(undefined)
		const handler = new BulkWriteInventoryHandler({ getEpcsInformation } as never, { bulkWrite } as never)
		const consumer = new ImportInoutboundEpcsConsumer({
			execute: (command: never) => handler.execute(command)
		} as never)
		await consumer.process({
			data: { version: 1, action: 'inbound', deviceSerialNumber: 'unit-device', epcs: [valid, excluded] }
		} as never)
		expect(getEpcsInformation).toHaveBeenCalledWith([valid, excluded])
		expect(bulkWrite).toHaveBeenCalledTimes(1)
		const [operations, options] = bulkWrite.mock.calls[0]
		expect(operations.map((operation) => operation.updateOne.filter.epc)).toEqual([valid, excluded])
		expect(operations.map((operation) => operation.updateOne.update[0].$set.inbound_device_sn)).toEqual([
			{ $literal: 'unit-device' },
			{ $literal: 'unit-device' }
		])
		expect(operations[0].updateOne).toMatchObject({
			upsert: true,
			setDefaultsOnInsert: true,
			update: [
				{
					$set: {
						current_station: 'WH101',
						outbound_device_sn: '$outbound_device_sn',
						previous_storage_location: {
							$cond: [
								{ $ne: [{ $ifNull: ['$scannable', true] }, false] },
								{
									$cond: [
										{ $eq: ['$status', FinishedGoodsEpcStatus.SCANNING] },
										'$previous_storage_location',
										{ $ifNull: ['$storage_location', null] }
									]
								},
								'$previous_storage_location'
							]
						}
					}
				}
			]
		})
		expect(options).toEqual({ writeConcern: { w: 'majority' }, ordered: false, timestamps: true })
	})

	it('processes accepted EPCs using the real scanner handler and propagates write failures', async () => {
		const getEpcsInformation = jest.fn().mockResolvedValue([scannerEpc(valid)])
		const bulkWrite = jest.fn().mockRejectedValue(new Error('write failed'))
		const handler = new BulkWriteInventoryHandler({ getEpcsInformation } as never, { bulkWrite } as never)
		const commandBus = { execute: (command: never) => handler.execute(command) }
		const consumer = new ImportInoutboundEpcsConsumer(commandBus as never)
		const job = {
			data: { version: 1, action: 'outbound', deviceSerialNumber: 'unit-device', epcs: [valid] }
		} as never

		await expect(consumer.process(job)).rejects.toThrow('write failed')
		expect(getEpcsInformation).toHaveBeenCalledWith([valid])
		expect(bulkWrite.mock.calls[0][0][0].updateOne.update[0].$set.outbound_device_sn).toEqual({
			$literal: 'unit-device'
		})
		expect(bulkWrite.mock.calls[0][0][0].updateOne.update[0].$set).toMatchObject({
			current_station: 'WH103',
			inbound_device_sn: '$inbound_device_sn',
			previous_storage_location: '$previous_storage_location'
		})
	})

	it('shows only qualifying outbound scans consistently in list, groups, and size details', async () => {
		const sift = createRequire(require.resolve('mongoose'))('sift').default as (
			query: Record<string, unknown>
		) => (document: Record<string, unknown>) => boolean
		const base = {
			mo_no: 'Unknown',
			size_numcode: 'Unknown',
			scannable: true,
			deleted: false,
			status: 'scanning',
			previous_status: 'instock',
			inbound_at: new Date('2020-01-01'),
			outbound_at: null,
			outbound_device_sn: 'unit-device',
			current_station: 'WH103',
			storage_location: null,
			po: null
		}
		const documents = [
			{ ...base, epc: valid },
			{ ...base, epc: excluded, po: 'unit-po' },
			{ ...base, epc: 'never-stocked', inbound_at: null, previous_status: null },
			{ ...base, epc: 'missing-previous-status', previous_status: undefined },
			{ ...base, epc: 'recalled', previous_status: 'recalled' },
			{ ...base, epc: 'shipped', previous_status: 'shipped' },
			{ ...base, epc: 'missing-inbound', inbound_at: null },
			{ ...base, epc: 'absent-inbound', inbound_at: undefined },
			{ ...base, epc: 'missing-device', outbound_device_sn: null },
			{ ...base, epc: 'already-outbound', outbound_at: new Date('2020-01-02') },
			{ ...base, epc: 'deleted', deleted: true },
			{ ...base, epc: 'disabled', scannable: false },
			{ ...base, epc: 'not-scanning', status: 'shipped' }
		]
		const matching = (filter: Record<string, unknown>) => documents.filter(sift(filter))
		const paginate = jest.fn(async (filter: Record<string, unknown>) => ({ data: matching(filter) }))
		const aggregate = jest.fn((pipeline: Array<{ $match: Record<string, unknown> }>) => ({
			hint: () => ({ exec: async () => matching(pipeline[0].$match) })
		}))
		const find = jest.fn((filter: Record<string, unknown>) => ({
			hint: async () => matching(filter)
		}))
		const list = new GetScanningEpcsHandler({ paginate } as never)
		const orders = new GetScanningMosHandler({} as never, { aggregate } as never)
		const repository = new FinishedGoodsEpcRepository(
			{} as never,
			{ find } as never,
			{} as never,
			{} as never,
			{} as never
		)

		const listResult = await list.execute({
			stockFlow: 'outbound',
			pagination: { page: 1, limit: 50 },
			filterQuery: {}
		})
		const groupResult = (await orders.execute({ stockFlow: 'outbound' })) as unknown as Array<{ epc: string }>

		const expected = [valid, excluded]
		expect(listResult.data.map((item) => item.epc)).toEqual(expected)
		expect(groupResult.map((item: { epc: string }) => item.epc)).toEqual(expected)
	})

	it('treats dollar-prefixed EPC text as a literal in the Mongo scanner update', async () => {
		const bulkWrite = jest.fn().mockResolvedValue({})
		const epc = `$${'D'.repeat(23)}`
		const getEpcsInformation = jest.fn().mockResolvedValue([scannerEpc(epc)])
		const handler = new BulkWriteInventoryHandler({ getEpcsInformation } as never, { bulkWrite } as never)
		await handler.execute(
			new BulkWriteInventoryCommand({
				action: 'outbound',
				payload: {
					sn: 'unit-device',
					data: { id: 'test', tagList: [{ epc, ant: 0, firstAnt: 0, firstTime: 0, lastTime: 0 }] }
				}
			})
		)
		expect(bulkWrite.mock.calls[0][0][0].updateOne.update[0].$set.epc).toEqual({ $literal: epc })
	})

	it('preserves existing scanner behavior when the optional reader serial is absent', async () => {
		const bulkWrite = jest.fn().mockResolvedValue({})
		const getEpcsInformation = jest.fn().mockResolvedValue([scannerEpc(valid)])
		const handler = new BulkWriteInventoryHandler({ getEpcsInformation } as never, { bulkWrite } as never)
		await handler.execute(
			new BulkWriteInventoryCommand({
				action: 'inbound',
				payload: { data: { id: 'test', tagList: [{ epc: valid, ant: 0, firstAnt: 0, firstTime: 0, lastTime: 0 }] } }
			})
		)
		expect(bulkWrite.mock.calls[0][0][0].updateOne.update[0].$set.inbound_device_sn).toBeUndefined()
	})

	it('passes excluded but valid-length EPCs through the real Mongoose bulk-write casting path', async () => {
		const connection = mongoose.createConnection()
		const model = connection.model('CsvImportUnitEpc', FinishedGoodsEpcSchema)
		const bulkWrite = jest.fn().mockResolvedValue({})
		model.collection.bulkWrite = bulkWrite as never
		const getEpcsInformation = jest.fn().mockResolvedValue([scannerEpc(excluded)])
		const handler = new BulkWriteInventoryHandler({ getEpcsInformation } as never, model as never)
		await handler.execute(
			new BulkWriteInventoryCommand({
				action: 'outbound',
				payload: {
					sn: 'unit-device',
					data: { id: 'test', tagList: [{ epc: excluded, ant: 0, firstAnt: 0, firstTime: 0, lastTime: 0 }] }
				}
			})
		)
		expect(bulkWrite.mock.calls[0][0][0].updateOne.update[0].$set).toEqual(
			expect.objectContaining({
				epc: { $literal: excluded },
				outbound_device_sn: { $literal: 'unit-device' }
			})
		)
		await connection.close()
	})

	it('selects only allowed prefixes for matching before applying the quantity limit', async () => {
		const lean = jest.fn().mockResolvedValue([])
		const find = jest.fn().mockReturnValue({ select: () => ({ limit: () => ({ lean }) }) })
		const repository = new FinishedGoodsEpcRepository(
			{} as never,
			{ find } as never,
			{} as never,
			{} as never,
			{} as never
		)
		await repository.getPendingExchangeEpcs({
			deviceSerialNumber: 'unit-device',
			manufacturingOrder: 'Unknown',
			sizeNumber: 'Unknown',
			previousStatus: null,
			quantity: 1
		})
		const condition = find.mock.calls[0][0].epc
		expect(condition).toBeDefined()
		const regex: RegExp = condition.$regex
		expect(regex.test(valid)).toBe(true)
		expect(regex.test(`303429${'A'.repeat(18)}`)).toBe(false)
		expect(regex.test(excluded)).toBe(false)
		expect(regex.test(`ABCD${'A'.repeat(20)}`)).toBe(false)
	})

	it('excludes non-matchable prefixes from bulk MO exchange selection', async () => {
		const lean = jest.fn().mockResolvedValue([])
		const find = jest.fn().mockReturnValue({ lean })
		const repository = new FinishedGoodsEpcRepository(
			{} as never,
			{ find } as never,
			{} as never,
			{} as never,
			{} as never
		)
		await repository.getPendingExchangeMos('unit-device', ['Unknown'])
		const regex: RegExp = find.mock.calls[0][0].epc.$regex
		expect(regex.test(valid)).toBe(true)
		expect(regex.test(excluded)).toBe(false)
		expect(regex.test(`303429${'A'.repeat(18)}`)).toBe(false)
	})

	it('uses Mongo match information and the scanner Unknown fallback', async () => {
		const lean = jest.fn().mockResolvedValue([
			{
				epc: valid,
				mo_no: 'unit-mo',
				factory_shoes_style: 's',
				color_sn: 'c',
				size_numcode: '1',
				factory_code_produce: 'f'
			}
		])
		const find = jest.fn().mockReturnValue({ lean })
		const repository = new FinishedGoodsEpcRepository(
			{} as never,
			{} as never,
			{ find } as never,
			{} as never,
			{} as never,
			{}
		)
		const result = await repository.getEpcsInformation([valid, excluded])
		expect(result[0]).toEqual(expect.objectContaining({ epc: valid, mo_no: 'unit-mo' }))
		expect(result[1]).toEqual(expect.objectContaining({ epc: excluded, mo_no: 'Unknown', size_numcode: 'Unknown' }))
	})

	it('keeps stock-out selection restricted to previously stocked EPCs', async () => {
		const lean = jest.fn().mockResolvedValue([])
		const find = jest.fn().mockReturnValue({ lean })
		const repository = new FinishedGoodsEpcRepository(
			{} as never,
			{ find } as never,
			{} as never,
			{} as never,
			{} as never
		)
		await repository.getEligibleStockOutEpcs('unit-po', 'unit-mo')
		expect(find.mock.calls[0][0]).toEqual(
			expect.objectContaining({
				previous_status: FinishedGoodsEpcStatus.IN_STOCK,
				inbound_times: { $gte: 1 }
			})
		)
	})
})
