import { ExcelColorPalette } from '@common/constants/excel-color-palette'
import { applyCommonStyles, type AutoFitColumnOptions, autoFitColumns } from '@common/helpers'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { IPendingInventoryFluctuation } from '@modules/finished-goods/application/ports/inventory-ledger.repository.port'
import { FinishedGoodsEpcStatus } from '@modules/finished-goods/domain/constants'
import {
	FinishedGoodsEpc,
	FinishedGoodsEpcModel
} from '@modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema'
import { IInventoryAuditRepository } from '@modules/inventory/application/ports/inventory-audit.repository.port'
import { InventoryClosureStatus } from '@modules/inventory/domain/constants'
import { ManufacturingOrder, ManufacturingOrderModel } from '@modules/order/schemas/manufacturing-order.schema'
import { InjectTransactionHost, Transactional, TransactionHost } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { addMonths, format } from 'date-fns'
import { Workbook } from 'exceljs'
import { AnyBulkWriteOperation, Types } from 'mongoose'
import { I18nContext, I18nService } from 'nestjs-i18n'
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino'
import { IInventoryReportResponse } from '../../../../application/interfaces'
import { InventoryAuditCheckoutPipelineBuilder } from '../builders/inventory-audit-checkout-pipeline.builder'
import { MoInventoryAudit, MoInventoryAuditDocument, MoInventoryAuditModel } from '../schemas/inventory-audit.schema'

@Injectable()
export class InventoryAuditRepository implements IInventoryAuditRepository {
	constructor(
		@InjectPinoLogger(InventoryAuditRepository.name)
		private readonly logger: PinoLogger,
		@InjectTransactionHost(DATA_WAREHOUSE_CONNECTION)
		private readonly txHost: TransactionHost<TransactionalAdapterMongoose>,
		@InjectModel(MoInventoryAudit.name, DATA_WAREHOUSE_CONNECTION)
		private readonly moInventoryAuditModel: MoInventoryAuditModel,
		@InjectModel(ManufacturingOrder.name, DATA_WAREHOUSE_CONNECTION)
		private readonly manufacturingOrderModel: ManufacturingOrderModel,
		@InjectModel(FinishedGoodsEpc.name, DATA_WAREHOUSE_CONNECTION)
		private readonly finishedGoodsEpcModel: FinishedGoodsEpcModel,
		private readonly i18nService: I18nService
	) {}

	public async getMonthlyInventoryAudit(
		month: string,
		manufacturingOrders: Array<string> = []
	): Promise<IInventoryReportResponse> {
		let isPlaceholder = false
		const currentYearMonth = format(new Date(), 'yyyy-MM')
		const allYearMonths = await this.moInventoryAuditModel.findOne(
			{},
			{ _id: 0, year_month: 1 },
			{ sort: { year_month: -1 }, lean: true }
		)
		const latestYearMonth = allYearMonths?.year_month

		let data = await this.moInventoryAuditModel
			.find({
				year_month: month,
				...(manufacturingOrders.length > 0 && { mo_no: { $in: manufacturingOrders } })
			})
			.lean({ virtuals: true })
			.populate([
				{
					path: 'mo_specification',
					select: 'brand_name factory_code_produce factory_shoes_style cust_shoes_style color_sn order_qty'
				},
				{
					path: 'storage_locations'
				}
			])
			.exec()

		if (data.length === 0 && month === currentYearMonth) {
			isPlaceholder = true
			data = await this.moInventoryAuditModel
				.find({
					year_month: latestYearMonth,
					...(manufacturingOrders.length > 0 && { mo_no: { $in: manufacturingOrders } })
				})
				.lean({ virtuals: true })
				.populate([
					{
						path: 'mo_specification',
						select: 'brand_name factory_code_produce factory_shoes_style cust_shoes_style color_sn order_qty'
					},
					{
						path: 'storage_locations'
					}
				])
				.exec()
		}

		const mappedData = data.map((item) => {
			const sizeLedger = Object.entries(item.size_ledger)
				.sort(([size1], [size2]) => size1.localeCompare(size2, undefined, { numeric: true }))
				.map(([size, fluctuation]) => {
					return {
						size_numcode: size,
						order_qty: fluctuation.order_qty,
						beginning_inventory_qty: fluctuation.beginning_inventory_qty,
						stocked_in_qty: fluctuation.stocked_in_qty,
						shipped_out_qty: fluctuation.shipped_out_qty,
						supplemental_stocked_in_qty: fluctuation.supplemental_stocked_in_qty,
						supplemental_shipped_out_qty: fluctuation.supplemental_shipped_out_qty,
						final_inventory_qty: fluctuation.final_inventory_qty
					}
				})

			const totalBeginningInventoryQty = sizeLedger.reduce((acc, curr) => acc + curr.beginning_inventory_qty, 0)
			const totalStockedInQty = sizeLedger.reduce((acc, curr) => acc + curr.stocked_in_qty, 0)
			const totalShippedOutQty = sizeLedger.reduce((acc, curr) => acc + curr.shipped_out_qty, 0)
			const totalSupplementalStockedInQty = sizeLedger.reduce(
				(acc, curr) => acc + curr.supplemental_stocked_in_qty - curr.supplemental_shipped_out_qty,
				0
			)

			return {
				mo_no: item.mo_no,
				order_qty: item.mo_specification?.order_qty,
				brand_name: item.mo_specification?.brand_name,
				factory_shoes_style: item.mo_specification?.factory_shoes_style,
				cust_shoes_style: item.mo_specification?.cust_shoes_style,
				color_sn: item.mo_specification?.color_sn,
				inventory_closure_status: item.inventory_closure_status,
				beginning_inventory_qty: totalBeginningInventoryQty,
				total_stocked_in_qty: totalStockedInQty,
				total_shipped_out_qty: totalShippedOutQty,
				total_supplemental_qty: totalSupplementalStockedInQty,
				storage_locations: item.storage_locations,
				final_inventory_qty:
					totalBeginningInventoryQty + totalStockedInQty - totalShippedOutQty + totalSupplementalStockedInQty,
				size_ledger: sizeLedger
			}
		})

		return { values: mappedData, isPlaceholder }
	}

	public async getInventoryAuditClosureStatus(month: string): Promise<InventoryClosureStatus[]> {
		const statuses = await this.moInventoryAuditModel
			.distinct('inventory_closure_status', { year_month: month })
			.exec()
		return statuses as InventoryClosureStatus[]
	}

	public async updateInventoryAuditFluctuation(
		pendingFluctuation:
			| IPendingInventoryFluctuation
			| Pick<IPendingInventoryFluctuation, 'mo_no' | 'size_ledger'>
			| Array<IPendingInventoryFluctuation>
		// storageLocation?: string
	) {
		const fluctuation = Array.isArray(pendingFluctuation) ? pendingFluctuation : [pendingFluctuation]

		const manufacturingOrders = await this.manufacturingOrderModel
			.find({ mo_no: { $in: fluctuation.map(({ mo_no }) => mo_no) } })
			.session(this.txHost.tx)
			.read('primary')
			.lean()

		// * Lấy danh sách các vị trí lưu kho của thành phẩm theo từng MO
		const storageLocations = await this.finishedGoodsEpcModel.aggregate<{
			mo_no: string
			storage_locations: Array<Types.ObjectId>
		}>(
			[
				{
					$match: {
						scannable: true,
						status: FinishedGoodsEpcStatus.IN_STOCK,
						mo_no: { $in: fluctuation.map(({ mo_no }) => mo_no) }
					}
				},
				{ $group: { _id: '$mo_no', storage_locations: { $addToSet: '$storage_location' } } },
				{ $project: { _id: 0, mo_no: '$_id', storage_locations: 1 } }
			],
			{ readPreference: 'primary', session: this.txHost.tx }
		)

		const manufacturingOrdersMap = new Map(manufacturingOrders.map((mo) => [mo.mo_no, mo]))
		const yearMonth = format(new Date(), 'yyyy-MM')

		// * Cập nhật lại tồn kho trong tháng
		const monthlyInventoryBulkWriteOperator = fluctuation.reduce((acc, curr) => {
			const moInventoryFluctuation = manufacturingOrdersMap.get(curr.mo_no)

			if (!moInventoryFluctuation) return acc

			const setOnInsertExpression = Object.entries(moInventoryFluctuation.size_ledger).reduce<
				Record<string, number | string>
			>((acc, [size, fluctuation]) => {
				return {
					...acc,
					[`size_ledger.${size}.order_qty`]: fluctuation.order_qty ?? 0,
					[`size_ledger.${size}.beginning_inventory_qty`]: 0,
					...(!Object.hasOwn(curr.size_ledger, size) && {
						[`size_ledger.${size}.stocked_in_qty`]: 0,
						[`size_ledger.${size}.shipped_out_qty`]: 0
					}),
					[`size_ledger.${size}.supplemental_stocked_in_qty`]: 0,
					[`size_ledger.${size}.supplemental_shipped_out_qty`]: 0
				}
			}, {})

			const incrementExpression = Object.entries(curr.size_ledger).reduce((acc, [size, fluctuation]) => {
				return {
					...acc,
					[`size_ledger.${size}.stocked_in_qty`]:
						(fluctuation.stocked_in_qty ?? 0) -
						(fluctuation.total_recall_tx ?? 0) +
						(fluctuation.total_return_tx ?? 0),
					[`size_ledger.${size}.shipped_out_qty`]: fluctuation.shipped_out_qty ?? 0
				}
			}, {})

			const bulkWriteOperator = {
				updateOne: {
					filter: { mo_no: curr.mo_no, year_month: yearMonth },
					update: {
						$setOnInsert: {
							mo_no: curr.mo_no,
							year_month: yearMonth,
							inventory_closure_status: 'pending',
							...setOnInsertExpression
						},
						$set: {
							storage_locations:
								storageLocations.find(({ mo_no }) => mo_no === curr.mo_no)?.storage_locations ?? []
						},
						$inc: { ...incrementExpression, revision: 1 }
					},
					upsert: true
				}
			} satisfies AnyBulkWriteOperation<MoInventoryAuditDocument>

			return [...acc, bulkWriteOperator]
		}, [])

		if (monthlyInventoryBulkWriteOperator.length > 0)
			await this.moInventoryAuditModel.bulkWrite(monthlyInventoryBulkWriteOperator, {
				session: this.txHost.tx,
				writeConcern: { w: 'majority' },
				ordered: true,
				timestamps: true
			})
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION)
	public async saveSupplementalQty(
		filterQuery: {
			mo_no: string
			year_month: string
		},
		update: Record<
			`size_ledger.${string}.supplemental_stocked_in_qty` | `size_ledger.${string}.supplemental_shipped_out_qty`,
			number
		>,
		updatedBy: Types.ObjectId
	): Promise<void> {
		await this.moInventoryAuditModel
			.updateOne(
				{ ...filterQuery, inventory_closure_status: 'pending' },
				{ $set: { ...update, updated_by: updatedBy }, $inc: { revision: 1 } }
			)
			.exec()
	}

	@Transactional<TransactionalAdapterMongoose>(DATA_WAREHOUSE_CONNECTION)
	public async checkoutInventoryAudit(month: string): Promise<any[]> {
		const checkoutMonth = format(new Date(month), 'yyyy-MM')
		const nextMonth = format(addMonths(new Date(month), 1), 'yyyy-MM')
		const currentMonth = format(new Date(), 'yyyy-MM')

		await this.moInventoryAuditModel
			.updateMany(
				{ year_month: currentMonth, inventory_closure_status: 'pending' },
				{
					$set: {
						inventory_closure_status: 'completed'
					},
					$inc: { revision: 1 }
				}
			)
			.exec()

		const pipeline = InventoryAuditCheckoutPipelineBuilder.build({
			checkoutMonth,
			nextMonth
		})

		return await this.moInventoryAuditModel.aggregate(pipeline).exec()
	}

	// #region Inventory report Excel
	public async exportExcelInventoryAudit(month: string, factoryCode: string, commandNumbers: string[]) {
		const currentLanguage = I18nContext.current()?.lang
		const workbook = new Workbook()
		const worksheet = workbook.addWorksheet(
			this.i18nService.t(`factory.${factoryCode}`, { lang: currentLanguage }) +
				' - ' +
				format(new Date(month), 'yyyy-MM')
		)

		worksheet.columns = [
			{
				header: this.i18nService.t('erp.fields.mo_no', { lang: currentLanguage }),
				key: 'mo_no'
			},
			{
				header: 'PO',
				key: 'po'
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
				header: this.i18nService.t('warehouse.fields.storage_name', { lang: currentLanguage }),
				key: 'storage'
			},
			{
				header: this.i18nService.t('erp.fields.order_qty', { lang: currentLanguage }),
				key: 'order_qty'
			},
			{
				header: this.i18nService.t('erp.fields.total_init_qty', { lang: currentLanguage }),
				key: 'init_inv_qty'
			},
			{
				header: this.i18nService.t('erp.fields.inbound_qty', { lang: currentLanguage }),
				key: 'stocked_in_qty'
			},
			{
				header: this.i18nService.t('erp.fields.outbound_qty', { lang: currentLanguage }),
				key: 'shipped_out_qty'
			},
			{
				header: this.i18nService.t('erp.fields.actual_inventory_qty', { lang: currentLanguage }),
				key: 'supplemental_qty'
			},
			{
				header: this.i18nService.t('erp.fields.final_inventory_qty', { lang: currentLanguage }),
				key: 'final_inv_qty'
			}
		].map((item) => ({ ...item, alignment: { vertical: 'middle', horizontal: 'center' } }))

		const { values: data } = await this.getMonthlyInventoryAudit(format(new Date(month), 'yyyy-MM'), commandNumbers)

		// * Add data to worksheet
		const filteredData = data.filter(
			(item) =>
				(item.beginning_inventory_qty > 0 ||
					item.total_stocked_in_qty > 0 ||
					item.total_shipped_out_qty > 0 ||
					item.total_supplemental_qty > 0 ||
					item.final_inventory_qty > 0) &&
				(Array.isArray(commandNumbers) && commandNumbers.length > 0 ? commandNumbers.includes(item.mo_no) : true)
		)
		for (const record of filteredData) {
			const row = worksheet.addRow(record)
			row.height = 30
			for (let i = 1; i <= worksheet.columns.length; i++) {
				row.getCell(i).fill = {
					type: 'pattern',
					pattern: 'solid',
					fgColor: { argb: ExcelColorPalette.BG_LIGHT_BLUE }
				}
			}
			for (const subRecord of record.size_ledger) {
				const subRow = worksheet.addRow([])
				subRow.getCell(5).value = subRecord.size_numcode + '#'
				subRow.getCell(5).fill = {
					type: 'pattern',
					pattern: 'solid',
					fgColor: { argb: ExcelColorPalette.BG_LIGHT_YELLOW }
				}
				subRow.getCell(5).font = { bold: true }
				subRow.getCell(6).value = subRecord.order_qty
				subRow.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
				subRow.getCell(7).value = subRecord.beginning_inventory_qty
				subRow.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
				subRow.getCell(8).value = subRecord.stocked_in_qty
				subRow.getCell(8).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
				subRow.getCell(9).value = subRecord.shipped_out_qty
				subRow.getCell(9).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
				subRow.getCell(10).value = subRecord.supplemental_stocked_in_qty - subRecord.supplemental_shipped_out_qty
				subRow.getCell(10).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
				subRow.getCell(11).value = subRecord.final_inventory_qty
				subRow.getCell(11).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'f2dcdb' } }
			}
		}

		// * Auto-fit columns
		autoFitColumns.call(worksheet, { minWidth: 16, excludeColumns: ['po', 'storage'] } satisfies AutoFitColumnOptions)

		// * Add header title
		worksheet.insertRow(1, null)
		worksheet.mergeCells('A1:K1')
		worksheet.getRow(1).font = { size: 14, bold: true }
		worksheet.getRow(1).height = 30
		worksheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center' }
		worksheet.getRow(2).font = { bold: true }
		worksheet.getRow(2).height = 30
		worksheet.getRow(2).alignment = { vertical: 'middle', horizontal: 'center' }

		worksheet.getCell('A1').fill = {
			type: 'pattern',
			pattern: 'solid',
			fgColor: { argb: ExcelColorPalette.BG_LIGHT_NEUTRAL }
		}
		worksheet.getCell('A1').alignment = { vertical: 'middle', horizontal: 'center' }
		worksheet.getCell('A1').value = this.i18nService.t('inoutbound.titles.file_monthly_inventory_report', {
			args: {
				factory: this.i18nService.t(`factory.${factoryCode}`, { lang: currentLanguage }),
				month: format(new Date(month), 'yyyy-MM')
			},
			lang: currentLanguage
		})

		// * Auto filter
		worksheet.autoFilter = `A2:D${2 + filteredData.length}`

		// * Freeze header row
		worksheet.views = [{ state: 'frozen', xSplit: 0, ySplit: 2 }]

		// * Cell styles
		worksheet.eachRow({ includeEmpty: false }, (row) => {
			row.alignment = { ...row.alignment, vertical: 'middle' }
			row.eachCell({ includeEmpty: true }, (cell) => {
				cell.font = { ...cell.font, name: 'Calibri', family: 1 }
				cell.border = {
					top: { style: 'thin', color: { argb: ExcelColorPalette.BORDER } },
					left: { style: 'thin', color: { argb: ExcelColorPalette.BORDER } },
					bottom: { style: 'thin', color: { argb: ExcelColorPalette.BORDER } },
					right: { style: 'thin', color: { argb: ExcelColorPalette.BORDER } }
				}
			})
		})

		// * Cell styles
		applyCommonStyles.call(worksheet)

		return await workbook.xlsx.writeBuffer()
	}
}
