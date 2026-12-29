import { Injectable, Logger } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import chunk from 'lodash/chunk'
import {
	ClientSession,
	LeanDocument,
	mongo,
	ProjectionType,
	Types,
	type FilterQuery,
	type QueryOptions
} from 'mongoose'

import { FALLBACK_VALUE } from '@common/constants'
import { MongoQueryBuilder } from '@common/helpers/mongo-query-builder'
import { DATA_WAREHOUSE_CONNECTION, DUPLICATE_KEY_ERROR_CODE } from '@databases/constants'
import { PaginationDTO } from '@modules/_base/dto/pagination.dto'
import { BaseMongoRepository } from '@modules/_base/repositories/base-mongo.abstract.repository'
import { DeleteManyDefectiveGoodsDTO } from '@modules/defective-goods/application/dto/defective-goods.dto'
import { InoutboundEpcQueryDTO } from '@modules/defective-goods/application/dto/filter-query.dto'
import {
	IDefectiveGoodsRepository,
	IKeysetPagination,
	IKeysetParams,
	PendingStockEpcFilter
} from '@modules/defective-goods/application/ports/defective-goods.repository.port'
import { CombinationStrategy } from '@modules/defective-goods/domain/constants'
import { ActiveEpcsRecombinationException } from '@modules/defective-goods/domain/exceptions'
import { IDefectiveGoods } from '@modules/defective-goods/domain/interfaces'
import {
	DefectiveGoodsDomainModel,
	IDefectiveGoodsProps
} from '@modules/defective-goods/domain/models/defective-goods.model'
import { decodeDescription } from '@modules/files/description-codec'
import { DefectiveGoods, DefectiveGoodsDocument, DefectiveGoodsModel } from '../schemas/defective-goods.schema'

@Injectable()
export class DefectiveGoodsRepository
	extends BaseMongoRepository<DefectiveGoodsDocument>
	implements IDefectiveGoodsRepository
{
	private readonly logger = new Logger(DefectiveGoodsRepository.name)

	constructor(
		@InjectModel(DefectiveGoods.name, DATA_WAREHOUSE_CONNECTION)
		private readonly defectiveGoodsModel: DefectiveGoodsModel
	) {
		super(defectiveGoodsModel)
	}

	public async create(models: DefectiveGoodsDomainModel[], session?: ClientSession) {
		try {
			const chunks = chunk(models, 1000)

			const created = []
			for (const chunkedDocuments of chunks) {
				const inserted = await this.defectiveGoodsModel.insertMany(
					chunkedDocuments.map((document) => document.toProps()),
					{ session }
				)
				created.push(
					inserted.map((document) => new DefectiveGoodsDomainModel(document.toObject<IDefectiveGoodsProps>()))
				)
			}
			return created.flat()
		} catch (error) {
			if (error['code'] === DUPLICATE_KEY_ERROR_CODE) throw new ActiveEpcsRecombinationException()
			throw error
		}
	}

	public async findById(id: string, session?: ClientSession) {
		const defectiveGoods = await this.defectiveGoodsModel
			.findById(id)
			.read('primary')
			.session(session ?? null)
			.lean<IDefectiveGoodsProps>(true)
		return defectiveGoods ? new DefectiveGoodsDomainModel(defectiveGoods) : null
	}

	public async find(
		filter: FilterQuery<DefectiveGoodsDocument>,
		projection: ProjectionType<DefectiveGoodsDocument> = null,
		options: QueryOptions<DefectiveGoodsDocument> = null,
		queryFn: Extract<keyof DefectiveGoodsModel, 'find' | 'findWithDeleted' | 'findDeleted'> = 'find' as const
	) {
		const documents = await this.defectiveGoodsModel[queryFn](
			filter,
			projection,
			options ?? { lean: { virtuals: true, autopopulate: true } }
		).lean<IDefectiveGoodsProps[]>({
			virtuals: true,
			autopopulate: true
		})
		return documents.map((document: IDefectiveGoodsProps) => new DefectiveGoodsDomainModel(document))
	}

	public async findPendingStockIn(filters: PendingStockEpcFilter, epcs: string[], take?: number) {
		return this.findPendingStockEpcs(filters, epcs, take, 'inbound')
	}

	public async findPendingStockOut(filters: PendingStockEpcFilter, epcs: string[], take?: number) {
		return this.findPendingStockEpcs(filters, epcs, take, 'outbound')
	}

	private async findPendingStockEpcs(
		filters: PendingStockEpcFilter,
		epcs: string[],
		take: number | undefined,
		flow: 'inbound' | 'outbound'
	) {
		const useVirtualEpcs = filters.combination_strategy === CombinationStrategy.MANUALLY
		const builder = MongoQueryBuilder.from(filters)
			.whereEqual('combination_strategy')
			.when(flow === 'inbound', (qb) => qb.whereFieldsAreNull('inbound_at', 'storage_location'))
			.when(flow === 'outbound', (qb) => qb.whereFieldsAreNotNull('inbound_at', 'storage_location'))
			.when(!useVirtualEpcs, (qb) => qb.whereIn('epc', epcs))
			.when(useVirtualEpcs, (qb) =>
				qb
					.whereEqual('brand_name')
					.whereEqual('defective_category')
					.whereEqual('epc')
					.whereEqual('po')
					.whereEqual('mo_no')
					.whereEqual('factory_shoes_style')
					.whereEqual('color_sn')
					.whereEqual('size_numcode')
			)

		return this.find(builder.build(), null, useVirtualEpcs ? { limit: take } : {})
	}

	override async paginate(
		filter: FilterQuery<DefectiveGoodsDocument>,
		{ page, limit = 10 }: PaginationDTO & Omit<QueryOptions<DefectiveGoodsDocument>, 'page' | 'limit'>
	) {
		const filterQuery = MongoQueryBuilder.from(filter)
			.whereEqual('deleted', false)
			.whereEqual('defective_category')
			.whereEqual('epc')
			.whereEqual('brand_name')
			.whereEqual('factory_shoes_style')
			.whereEqual('cust_shoes_style')
			.whereEqual('color_sn')
			.whereEqual('size_numcode')
			.whereEqual('sewing_line')
			.whereEqual('assembly_line')
			.whereEqual('mo_no')
			.whereEqual('po')
			.whereDateEqual('created_at')
			.build()

		const countDocuments = async (): Promise<number> => {
			return await this.defectiveGoodsModel.countDocuments(filterQuery)
		}

		const result = await this.defectiveGoodsModel.paginate(filterQuery, {
			page,
			limit,
			leanWithVirtuals: true,
			autopopulate: true,
			useCustomCountFn: countDocuments
		})

		await Promise.all(
			result.docs.map(async (doc) => {
				doc.defective_description = await decodeDescription(doc.defective_description)
			})
		)
		return {
			data: result.docs,
			page: result.page,
			limit: result.limit,
			totalDocs: result.totalDocs,
			totalPages: result.totalPages,
			hasNextPage: result.hasNextPage,
			hasPrevPage: result.hasPrevPage,
			nextPage: result.nextPage,
			prevPage: result.prevPage
		} satisfies Pagination<IDefectiveGoods>
	}

	public async updateById(id: string, update: DefectiveGoodsDomainModel, session?: ClientSession) {
		const result = await this.defectiveGoodsModel
			.findByIdAndUpdate(id, update.toProps(), { session })
			.lean<IDefectiveGoodsProps>({ virtuals: true, autopopulate: true })
		return new DefectiveGoodsDomainModel(result)
	}

	public async deleteMany(filter: DeleteManyDefectiveGoodsDTO) {
		const filterQuery = MongoQueryBuilder.from(filter as DeleteManyDefectiveGoodsDTO & { _id })
			.whereFieldsAreEqual(
				'defective_category',
				'brand_name',
				'factory_shoes_style',
				'cust_shoes_style',
				'color_sn',
				'size_numcode',
				'sewing_line',
				'assembly_line',
				'mo_no',
				'po'
			)
			.whereDateEqual('created_at')
			.when(Array.isArray(filter.including_ids), (qb) => qb.whereIn('_id', filter.including_ids as string[]))
			.when(Array.isArray(filter.excluding_ids), (qb) => qb.whereNotIn('_id', filter.excluding_ids))
			.build()

		const pendingDeleteItems = await this.defectiveGoodsModel
			.find(filterQuery, {
				readPreference: 'primary' satisfies mongo.ReadPreferenceMode
			})
			.lean<IDefectiveGoodsProps[]>(true)
			.then((docs) => docs.map((item) => new DefectiveGoodsDomainModel(item)))

		const chunks = chunk(pendingDeleteItems, 5000)
		await Promise.all(chunks.map((chunk) => super.softDeleteManyByIds(chunk.map((item) => item.id.toString()))))

		return pendingDeleteItems
	}

	public async getInoutboundEpcs(
		stockFlow: 'inbound' | 'outbound',
		filter: Omit<InoutboundEpcQueryDTO, 'cursor' | 'direction' | 'page' | 'limit' | 'take'>,
		{ page = 1, take, cursor, direction = 'next' }: IKeysetParams
	) {
		const PER_PAGE = 50
		const isPrev = !!cursor && direction === 'prev'

		const queryBuilder = MongoQueryBuilder.from({
			...filter,
			_id: cursor ? this.decodeCursor(cursor) : null,
			deleted: false,
			combination_strategy: CombinationStrategy.MANUALLY,
			inbound_at: null,
			outbound_at: null,
			storage_location: null
		})
			.whereFieldsAreEqual(
				'defective_category',
				'combination_strategy',
				'brand_name',
				'po',
				'mo_no',
				'factory_shoes_style',
				'color_sn',
				'size_numcode',
				'unit'
			)
			.when(stockFlow === 'inbound', (qb) => qb.whereFieldsAreNull('inbound_at', 'storage_location'))
			.when(stockFlow === 'outbound', (qb) =>
				qb.whereFieldsAreNotNull('inbound_at', 'storage_location').whereFieldsAreNull('outbound_at')
			)

		const filterQueries = queryBuilder.build()
		const keysetFilterQueries = queryBuilder
			.when(isPrev, (qb) => qb.whereLessThan('_id'))
			.when(!isPrev && !!cursor, (qb) => qb.whereGreaterThan('_id'))
			.build()

		/**
		 * @description Get the total count of documents matching the query, using the cache if available. Respect the 'take' limit if provided.
		 * * If we have a cached count, use it directly
		 * * In case `take` is available and less than the cached count, use `take` primarily (Frontend will likely request fewer items than the total count).
		 */
		const countDocuments = async (): Promise<number> => {
			const totalDocs = await this.defectiveGoodsModel.countDocuments(filterQueries)
			return take && take < totalDocs ? take : totalDocs
		}

		const _limit = typeof take === 'number' && take < PER_PAGE ? take : PER_PAGE
		const sortingDirection = isPrev ? 1 : -1

		const [rows, totalDocs] = await Promise.all([
			this.defectiveGoodsModel
				.find(keysetFilterQueries)
				.select(
					'_id epc defective_category brand_name po mo_no factory_shoes_style color_sn size_numcode unit inbound_at'
				)
				.sort({ _id: sortingDirection })
				.limit(_limit + 1)
				.lean<
					Pick<
						LeanDocument<DefectiveGoodsDocument>,
						| '_id'
						| 'epc'
						| 'defective_category'
						| 'brand_name'
						| 'po'
						| 'mo_no'
						| 'factory_shoes_style'
						| 'color_sn'
						| 'size_numcode'
						| 'unit'
						| 'inbound_at'
					>[]
				>(),
			countDocuments()
		])

		const totalPages = Math.ceil(totalDocs / _limit)
		const hasNextPage = page < totalPages
		const data = rows.slice(0, _limit)
		const hasPrevPage = isPrev ? page < totalPages && page > 1 : !!cursor

		if (isPrev) data.reverse() // reverse to maintain correct display order for previous page

		return {
			data,
			hasNextPage,
			hasPrevPage,
			limit: _limit,
			page,
			nextPage: hasNextPage ? page + 1 : null,
			prevPage: hasPrevPage ? Math.max(page - 1, 1) : null,
			totalDocs,
			totalPages,
			nextCursor: hasNextPage && rows.length ? this.encodeCursor(rows[rows.length - 1]._id) : null,
			prevCursor: hasPrevPage && rows.length ? this.encodeCursor(rows[0]._id) : null
		} satisfies IKeysetPagination<ArrayElement<typeof rows>>
	}

	private encodeCursor(id: unknown): string {
		return Buffer.from(String(id)).toString('base64url')
	}

	private decodeCursor(cursor: string): Types.ObjectId {
		const id = Buffer.from(cursor, 'base64url').toString()
		if (!Types.ObjectId.isValid(id)) throw new Error('Invalid cursor')
		return new Types.ObjectId(id)
	}

	public async getScanningSizeQty(epcs: string[]) {
		const data = await super.findAll(
			{ epc: { $in: epcs }, combination_strategy: { $ne: CombinationStrategy.MANUALLY } },
			{ factory_shoes_style: 1, color_sn: 1, size_numcode: 1, epc: 1 },
			{ lean: true }
		)

		const unknownEpcs = epcs.filter((item) => !data.some((d) => d.epc === item))

		const groupedData = new Map<string, Map<string, number>>()

		data.forEach((item) => {
			const groupKey = `${item.factory_shoes_style}/${item.color_sn}`
			const sizeKey = item.size_numcode

			if (!groupedData.has(groupKey)) {
				groupedData.set(groupKey, new Map<string, number>())
			}

			const sizeMap = groupedData.get(groupKey)
			sizeMap.set(sizeKey, (sizeMap.get(sizeKey) || 0) + 1)
		})

		const result = Array.from(groupedData.entries()).map(([group, sizes]) => {
			const [factory_shoes_style, color_sn] = group.split('/')
			return {
				factory_shoes_style,
				color_sn,
				sizes: Array.from(sizes.entries()).map(([size_numcode, qty]) => ({
					size_numcode,
					qty
				}))
			}
		})

		if (unknownEpcs.length > 0)
			result.push({
				factory_shoes_style: FALLBACK_VALUE,
				color_sn: FALLBACK_VALUE,
				sizes: [{ size_numcode: FALLBACK_VALUE, qty: unknownEpcs.length }]
			})

		return result
	}

	public async stockIn(models: DefectiveGoodsDomainModel[], session?: ClientSession) {
		const result = await this.defectiveGoodsModel.bulkWrite(
			models.map((m) => ({
				updateOne: {
					filter: {
						epc: m.epc,
						deleted: false,
						inbound_at: null,
						storage_location: null,
						updated_at: m.toProps('updated_at').updated_at
					},
					update: m.toProps('storage_location', 'inbound_at', 'updated_by')
				}
			})),
			{ session }
		)
		if (result.matchedCount !== models.length) throw new Error('Some defective goods changed before stock in')
	}

	public async stockOut(models: DefectiveGoodsDomainModel[], session?: ClientSession) {
		const result = await this.defectiveGoodsModel.bulkWrite(
			models.map((m) => ({
				updateOne: {
					filter: { epc: m.epc, deleted: false, updated_at: m.toProps('updated_at').updated_at },
					update: m.toProps('outbound_purpose', 'outbound_at', 'po', 'deleted', 'updated_by', 'defective_category')
				}
			})),
			{ session }
		)
		if (result.matchedCount !== models.length) throw new Error('Some defective goods changed before stock out')
	}
}
