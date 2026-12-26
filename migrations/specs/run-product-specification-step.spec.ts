import { Readable } from 'node:stream'
import { runProductSpecificationStep } from '../commands/run-product-specification-step'

describe('runProductSpecificationStep', () => {
	afterEach(() => jest.useRealTimers())

	it('queries each year from 2019 through the current year and merges matching specifications', async () => {
		jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }).setSystemTime(new Date(2021, 5, 1))
		const years: string[] = []
		const rowsByYear: Record<string, object[]> = {
			'2019': [
				{
					brand_name: 'UGG',
					factory_shoes_style: 'F1',
					cust_shoes_style: 'C1',
					product_variants: JSON.stringify([{ color_sn: 'BLACK', sizes: [{ size_numcode: '7' }] }])
				}
			],
			'2021': [
				{
					brand_name: 'UGG',
					factory_shoes_style: 'F1',
					cust_shoes_style: 'C1',
					product_variants: JSON.stringify([
						{ color_sn: 'BLACK', sizes: [{ size_numcode: '8' }] },
						{ color_sn: 'WHITE', sizes: [{ size_numcode: '9' }] }
					])
				}
			]
		}
		const pool = {
			request: () => {
				let year = ''
				return {
					input: (name: string, value: string) => {
						if (name === 'created') year = value
					},
					toReadableStream: () => Readable.from(rowsByYear[year] ?? []),
					query: async () => {
						years.push(year)
					},
					cancel: () => undefined
				}
			}
		}
		const updateOne = jest.fn().mockResolvedValue({ acknowledged: true })
		const database = { collection: () => ({ createIndex: jest.fn(), updateOne }) }

		expect(await runProductSpecificationStep(pool, database as never)).toEqual({ productSpecifications: 1 })
		expect(years).toEqual(['2019', '2020', '2021'])
		expect(updateOne).toHaveBeenCalledTimes(1)
		expect(updateOne).toHaveBeenCalledWith(
			{ brand_name: 'UGG', factory_shoes_style: 'F1', cust_shoes_style: 'C1' },
			{
				$set: {
					product_variants: [
						{ color_sn: 'BLACK', sizes: ['7', '8'] },
						{ color_sn: 'WHITE', sizes: ['9'] }
					]
				}
			},
			{ upsert: true }
		)
	})

	it('stops without writing when a yearly SQL query fails', async () => {
		jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }).setSystemTime(new Date(2021, 5, 1))
		const years: string[] = []
		const pool = {
			request: () => {
				let year = ''
				return {
					input: (_name: string, value: string) => {
						year = value
					},
					toReadableStream: () => Readable.from([]),
					query: async () => {
						years.push(year)
						if (year === '2020') throw new Error('SQL timeout')
					},
					cancel: () => undefined
				}
			}
		}
		const collection = jest.fn()

		await expect(runProductSpecificationStep(pool, { collection } as never)).rejects.toThrow('SQL timeout')
		expect(years).toEqual(['2019', '2020'])
		expect(collection).not.toHaveBeenCalled()
	})
})
