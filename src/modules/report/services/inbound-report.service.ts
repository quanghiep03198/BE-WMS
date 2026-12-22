import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { InjectModel } from '@nestjs/mongoose'
import { InjectDataSource } from '@nestjs/typeorm'
import { format } from 'date-fns'
import { Workbook } from 'exceljs'
import { I18nContext, I18nService } from 'nestjs-i18n'
import { DataSource } from 'typeorm'

import { ExcelColorPalette } from '@common/constants/excel-color-palette'
import { applyCommonStyles, autoFitColumns, type AutoFitColumnOptions } from '@common/helpers'
import { DATA_SOURCE_DATA_LAKE, DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { IDepartment } from '@modules/department/department.repository.interface'
import { DailyMoInventoryLedgerModel } from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/daily-mo-inventory-ledger.schema'
import {
	calculateManufacturingOrderInstockQty,
	ManufacturingOrder,
	ManufacturingOrderModel,
	ManufacturingOrderSizeLedger
} from '@modules/order/schemas/manufacturing-order.schema'
import { IStorageLocation } from '@modules/warehouse/domain/interfaces/storage-location.interface'
import {
	DailyMoInventoryLedger,
	InventoryLedgerTransaction
} from '../../finished-goods/infrastructure/persistence/mongodb/schemas/daily-mo-inventory-ledger.schema'
import { IInboundReportResponse } from '../interfaces'

type DailySizeLedger = Record<
	string,
	{
		stocked_in_qty?: number | null
		total_recall_tx?: number | null
		total_return_tx?: number | null
	} | null
>

type InboundHistoryDocument = Omit<ManufacturingOrder, 'size_ledger'> & {
	size_ledger: Record<string, Omit<ManufacturingOrderSizeLedger, 'instock_qty' | 'missing_qty'>>
	daily_inbound_history: Array<
		Omit<DailyMoInventoryLedger, 'size_ledger' | 'transaction_history'> & {
			size_ledger: DailySizeLedger
			transaction_history: Record<
				string,
				Omit<InventoryLedgerTransaction, 'size_ledger'> & {
					size_ledger: DailySizeLedger
				}
			>
		}
	>
}

function normalizeDailySizeLedger(sizeLedger: DailySizeLedger) {
	return Object.fromEntries(
		Object.entries(sizeLedger).map(([size, ledger]) => {
			if (ledger === null) return [size, null]
			const { stocked_in_qty = 0, total_recall_tx = 0, total_return_tx = 0 } = ledger
			return [size, { ...ledger, stocked_in_qty, total_recall_tx, total_return_tx }]
		})
	)
}

@Injectable()
export class InboundReportService {
	private readonly logger = new Logger(InboundReportService.name)

	constructor(
		@InjectDataSource(DATA_SOURCE_DATA_LAKE) private readonly dataSource: DataSource,
		@InjectModel(DailyMoInventoryLedger.name, DATA_WAREHOUSE_CONNECTION)
		private readonly dailyMoInventoryLedgerModel: DailyMoInventoryLedgerModel,
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly manufacturingOrderModel: ManufacturingOrderModel,
		private readonly i18nService: I18nService,
		private readonly configService: ConfigService<ProcessEnv>
	) {}

	public async getDailyInventoryLedger(date: string): Promise<IInboundReportResponse> {
		const docs = await this.dailyMoInventoryLedgerModel
			.find({
				date,
				$expr: {
					$anyElementTrue: [
						{
							$map: {
								input: { $objectToArray: { $ifNull: ['$transaction_history', {}] } },
								as: 'transaction',
								in: { $eq: ['$$transaction.v.voided', false] }
							}
						}
					]
				}
			})
			.populate([
				{
					path: 'mo_specification',
					select: 'factory_shoes_style color_sn factory_code_produce order_qty size_ledger',
					strictPopulate: false
				},
				{
					path: 'transaction_history.$*.assembly_line',
					select: 'name'
				},
				{
					path: 'transaction_history.$*.storage_location',
					select: 'name'
				}
			])
			.lean<
				Array<{
					mo_no: string
					mo_specification: {
						factory_shoes_style: string
						color_sn: string
						factory_code_produce: string
						order_qty: number
						size_ledger: Record<
							string,
							{ stocked_in_qty: number; total_recall_tx: number; total_return_tx: number }
						>
					}
					transaction_history: Record<
						string,
						{
							assembly_line: IDepartment
							storage_location: IStorageLocation
							size_ledger: Record<
								string,
								{ stocked_in_qty: number; total_recall_tx: number; total_return_tx: number }
							>
						}
					>
				}>
			>({ virtuals: true, autopopulate: true })
			.exec()

		const data = docs
			.flatMap((doc) => {
				const accumulatedQty = Object.values(doc.mo_specification.size_ledger).reduce(
					(acc, fluctuation) =>
						acc + fluctuation.stocked_in_qty - fluctuation.total_recall_tx + fluctuation.total_return_tx,
					0
				)
				const missingQty = doc.mo_specification.order_qty - accumulatedQty

				return Object.entries(
					Object.groupBy(Object.values(doc.transaction_history), (item) => JSON.stringify(item.assembly_line))
				).map(([assembly, tx]) => {
					const assemblyLine = JSON.parse(assembly)

					return {
						factory_code_produce: doc.mo_specification.factory_code_produce,
						mo_no: doc.mo_no,
						factory_shoes_style: doc.mo_specification.factory_shoes_style,
						color_sn: doc.mo_specification.color_sn,
						assembly_line: assemblyLine,
						storage_locations: Array.from(new Set(tx.map((item) => item.storage_location.name))).sort((a, b) =>
							a.localeCompare(b)
						),
						order_qty: doc.mo_specification.order_qty,
						daily_inbound_qty: tx.reduce((acc, fluctuation) => {
							return (
								acc +
								Object.values(fluctuation.size_ledger).reduce((subAcc, ledger) => {
									ledger.stocked_in_qty ??= 0
									ledger.total_recall_tx ??= 0
									ledger.total_return_tx ??= 0
									return subAcc + ledger.stocked_in_qty - ledger.total_recall_tx + ledger.total_return_tx
								}, 0)
							)
						}, 0),
						accumulated_qty: accumulatedQty,
						missing_qty: missingQty,
						size_ledger: Object.entries(
							tx.reduce(
								(acc, fluctuation) => {
									fluctuation.size_ledger ??= {}
									for (const size in fluctuation.size_ledger) {
										const ledger = fluctuation.size_ledger[size]
										ledger.stocked_in_qty ??= 0
										ledger.total_recall_tx ??= 0
										ledger.total_return_tx ??= 0
										acc[size] ??= { stocked_in_qty: 0, total_recall_tx: 0, total_return_tx: 0 }
										acc[size].stocked_in_qty += ledger.stocked_in_qty
										acc[size].total_recall_tx += ledger.total_recall_tx
										acc[size].total_return_tx += ledger.total_return_tx
									}
									return acc
								},
								{} as Record<
									string,
									{ stocked_in_qty: number; total_recall_tx: number; total_return_tx: number }
								>
							)
						).map(([size, ledger]) => ({
							size_numcode: size,
							qty: ledger.stocked_in_qty - ledger.total_recall_tx + ledger.total_return_tx
						}))
					} satisfies ArrayElement<IInboundReportResponse>
				})
			})
			.filter((item) => item.daily_inbound_qty > 0)

		this.logger.debug(data)

		return data
	}

	public async getInboundHistory(manufacturingOrder: string) {
		const doc = await this.manufacturingOrderModel
			.findOne({ mo_no: manufacturingOrder })
			.populate([
				{
					path: 'daily_inbound_history',
					select: 'date mo_no size_ledger total_balance transaction_history',
					populate: [
						{
							path: 'transaction_history.$*.assembly_line',
							select: 'name'
						},
						{
							path: 'transaction_history.$*.storage_location',
							select: 'name'
						}
					]
				}
			])
			.lean<InboundHistoryDocument | null>({ virtuals: true })
			.exec()

		console.log(doc)
		if (!doc) return null

		if (!doc.size_ledger) {
			throw new Error(`Missing size_ledger for manufacturing order ${manufacturingOrder}`)
		}

		const sizeLedger = Object.fromEntries(
			Object.entries(doc.size_ledger).map(([size, ledger]) => {
				const instock_qty = calculateManufacturingOrderInstockQty(ledger)
				return [size, { ...ledger, instock_qty, missing_qty: ledger.order_qty - instock_qty }]
			})
		)
		const accumulatedInboundQty = Object.values(sizeLedger).reduce((acc, curr) => acc + curr.instock_qty, 0)

		const missingQty = doc.order_qty - accumulatedInboundQty

		return {
			...doc,
			size_ledger: sizeLedger,
			accumulated_inbound_qty: accumulatedInboundQty,
			missing_qty: missingQty,
			daily_inbound_history: doc.daily_inbound_history
				.filter((item) => {
					if (!item.transaction_history) {
						this.logger.warn(
							`Missing transaction_history for manufacturing order ${manufacturingOrder} on ${item.date}`
						)
						return false
					}
					return Object.values(item.transaction_history).some((tx) => !tx.voided)
				})
				.map((item) => ({
					...item,
					size_ledger: normalizeDailySizeLedger(item.size_ledger),
					transaction_history: Object.values(item.transaction_history).map((tx) => ({
						...tx,
						voided: tx.voided === undefined ? false : tx.voided,
						size_ledger: tx.size_ledger && normalizeDailySizeLedger(tx.size_ledger)
					}))
				})),
			progress: ((accumulatedInboundQty / doc.order_qty) * 100).toFixed(2) + '%'
		}
	}

	async exportDailyInboundToExcel(date: string) {
		const factoryCode = this.configService.get<FactoryCode>('APP_TENANCY')
		const currentLanguage = I18nContext.current()?.lang
		console.log('currentLanguage', currentLanguage)

		const workbook = new Workbook()
		const worksheet = workbook.addWorksheet(
			this.i18nService.t(`factory.${factoryCode}`, { lang: currentLanguage }) +
				' - ' +
				format(new Date(date), 'yyyy-MM-dd')
		)
		worksheet.columns = [
			{
				header: this.i18nService.t('erp.fields.mo_no', { lang: currentLanguage }),
				key: 'mo_no'
			},
			{
				header: this.i18nService.t('erp.fields.shoestyle_codefactory', { lang: currentLanguage }),
				key: 'factory_shoes_style'
			},
			{
				header: this.i18nService.t('erp.fields.color_sn', { lang: currentLanguage }),
				key: 'color_sn'
			},
			{
				header: this.i18nService.t('erp.fields.assembly_dept_name', { lang: currentLanguage }),
				key: `assembly_line`
			},
			{
				header: this.i18nService.t('warehouse.fields.storage_name', { lang: currentLanguage }),
				key: 'storage_locations'
			},
			{
				header: this.i18nService.t('erp.fields.order_qty', { lang: currentLanguage }),
				key: 'order_qty'
			},
			{
				header: this.i18nService.t('erp.fields.daily_inbound_qty', { lang: currentLanguage }),
				key: 'daily_inbound_qty'
			},
			{
				header: this.i18nService.t('erp.fields.accumulated_qty', { lang: currentLanguage }),
				key: 'accumulated_qty'
			},
			{
				header: this.i18nService.t('erp.fields.missing_qty', { lang: currentLanguage }),
				key: 'missing_qty'
			}
		].map((item) => ({ ...item, alignment: { vertical: 'middle', horizontal: 'center' } }))

		const data = await this.getDailyInventoryLedger(date)

		this.logger.debug(data)

		for (const record of data) {
			const row = worksheet.addRow({
				...record,
				assembly_line: record.assembly_line.name[currentLanguage],
				storage_locations: record.storage_locations.join(',')
			})

			row.height = 20
			row.alignment = { vertical: 'middle', horizontal: 'center' }
			for (let i = 1; i <= worksheet.columns.length; i++) {
				row.getCell(i).fill = {
					type: 'pattern',
					pattern: 'solid',
					fgColor: { argb: ExcelColorPalette.BG_LIGHT_BLUE }
				}
			}
			for (const subRecord of record.size_ledger) {
				const row = worksheet.addRow([])
				row.alignment = { vertical: 'middle', horizontal: 'center' }
				row.getCell(2).value = subRecord.size_numcode + '#'
				row.getCell(2).fill = {
					type: 'pattern',
					pattern: 'solid',
					fgColor: { argb: ExcelColorPalette.BG_LIGHT_YELLOW }
				}
				row.getCell(3).value = subRecord.qty
				row.getCell(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
			}
		}

		// * Auto fit columns
		autoFitColumns.call(worksheet, {
			minWidth: 20,
			excludeColumns: ['assembly_lines', 'storage_location']
		} satisfies AutoFitColumnOptions)

		// * Add title
		worksheet.insertRow(1, null)
		worksheet.getRow(1).font = { bold: true, size: 14 }
		worksheet.getRow(1).height = 30
		worksheet.getRow(2).font = { bold: true }
		worksheet.getRow(2).height = 30
		worksheet.mergeCells('A1:I1')
		worksheet.getCell('A1').alignment = { vertical: 'middle', horizontal: 'center' }
		worksheet.getCell('A1').fill = {
			type: 'pattern',
			pattern: 'solid',
			fgColor: { argb: ExcelColorPalette.BG_LIGHT_NEUTRAL }
		}
		worksheet.getCell('A1').font = { bold: true, size: 16 }
		worksheet.getCell('A1').value = this.i18nService.t(`inoutbound.titles.daily_inbound_report`, {
			args: {
				factory: this.i18nService.t(`factory.${factoryCode}`, { lang: currentLanguage }),
				date: format(new Date(date), 'yyyy-MM-dd')
			},
			lang: currentLanguage
		})

		const footerRow = worksheet.addRow(Array.from({ length: worksheet.columns.length }, () => null))
		footerRow.height = 30
		worksheet.mergeCells(`A${footerRow.number}:G${footerRow.number}`)
		worksheet.mergeCells(`H${footerRow.number}:I${footerRow.number}`)
		worksheet.getCell(`A${footerRow.number}`).value = this.i18nService.t('erp.fields.total_daily_productivity', {
			lang: currentLanguage
		})
		worksheet.getCell(`H${footerRow.number}`).value = data.reduce((acc, curr) => acc + curr.daily_inbound_qty, 0)
		worksheet.getCell(`H${footerRow.number}`).style = {
			font: { color: { argb: ExcelColorPalette.DESTRUCTIVE_FOREGROUND } }
		}
		footerRow.eachCell((cell) => {
			cell.font = { bold: true, size: 12 }
			cell.style.fill = {
				type: 'pattern',
				pattern: 'solid',
				fgColor: { argb: ExcelColorPalette.BG_LIGHT_NEUTRAL }
			}
		})

		// * Freeze header row at top
		worksheet.views = [{ state: 'frozen', xSplit: 0, ySplit: 2 }]

		// * Cell styles
		applyCommonStyles.call(worksheet)

		return await workbook.xlsx.writeBuffer()
	}
}
