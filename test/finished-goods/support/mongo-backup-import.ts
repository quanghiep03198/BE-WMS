import { mongo } from 'mongoose'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { assertIsolatedMongoImportIdentity, assertIsolatedMongoImportTarget } from './isolated-runtime'
import { assertRunnerWriteTarget } from './test-environment'

export type MongoBackupCollection =
	| 'finished_goods_epcs'
	| 'finished_goods_epcs_match'
	| 'manufacturing_orders'
	| 'purchase_orders'
	| 'daily_mo_inventory_ledger'
	| 'daily_po_shipping_progress'

export type MongoImportDocument = Record<string, unknown>
export type MongoSelection = { moNumbers: string[]; poNumbers: string[] }
export type MongoImportIndex = {
	name: string
	key: Record<string, 1 | -1>
	unique?: boolean
	sparse?: boolean
	partialFilterExpression?: MongoImportDocument
	collation?: mongo.CollationOptions
	expireAfterSeconds?: number
}
export type MongoCollectionReport = {
	source: number
	destination: number
	inserted: number
	matched: number
	missing: number
	conflicts: number
}
export type MongoImportReport = {
	collections: Partial<Record<MongoBackupCollection, MongoCollectionReport>>
	missingPurchaseOrders: number
}

export type MongoImportWriter = {
	insert(collection: MongoBackupCollection, document: MongoImportDocument): Promise<void>
	// Compensation only: removes exactly a document this import inserted, after verifying its content.
	remove(collection: MongoBackupCollection, document: MongoImportDocument): Promise<void>
}

export type MongoTransactionBudget = { maxDocuments: number; maxBytes: number; maxMilliseconds: number }

/** Hard ceiling per Mongo transaction; callers may only lower it. */
export const MONGO_TRANSACTION_BUDGET: Readonly<MongoTransactionBudget> = Object.freeze({
	maxDocuments: 1000,
	maxBytes: 8 * 1024 * 1024,
	maxMilliseconds: 30_000
})
const MONGO_CAPACITY_FACTOR = 4

export type MongoImportDependencies = {
	// Real adapters must revalidate Task 1 Docker/runtime/endpoint/replica identity here,
	// including before connecting. A previous check cannot eliminate shared-host races.
	assertSafeTarget(): Promise<void>
	source: {
		collections: { name: MongoBackupCollection; indexes: MongoImportIndex[]; options?: MongoImportDocument }[]
		// Reopen an immutable, reviewed BSON snapshot for each pass; never a live database.
		open(collection: MongoBackupCollection): AsyncIterable<MongoImportDocument>
	}
	destination: {
		databaseName: string
		collectionOptions?(collection: MongoBackupCollection): Promise<MongoImportDocument | undefined>
		indexes(collection: MongoBackupCollection): Promise<MongoImportIndex[]>
		// Free bytes on the destination storage; the import fails closed without it.
		capacity?(): Promise<number>
		// Read with promoteValues:false so numeric BSON types survive reconciliation.
		find(collection: MongoBackupCollection, filter: MongoImportDocument): Promise<MongoImportDocument[]>
		// Reads through find() during work must use the same transaction/session.
		// Abort on error; insert only (never upsert/update existing records).
		transaction(work: (writer: MongoImportWriter) => Promise<void>): Promise<void>
	}
}

const REQUIRED_INDEXES: Record<MongoBackupCollection, MongoImportIndex> = {
	finished_goods_epcs: { name: 'idx_epc', key: { epc: 1 }, unique: true },
	finished_goods_epcs_match: { name: 'idx_epc', key: { epc: 1 }, unique: true },
	manufacturing_orders: { name: 'idx_mo', key: { mo_no: 1 }, unique: true },
	purchase_orders: { name: 'po_idx', key: { po: 1 }, unique: true },
	daily_mo_inventory_ledger: { name: 'idx_date_mo', key: { date: 1, mo_no: 1 }, unique: true },
	daily_po_shipping_progress: { name: 'idx_date_po', key: { date: 1, po: 1 }, unique: true }
}

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical)
	if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
		return Object.fromEntries(
			Object.entries(value)
				.sort(([left], [right]) => left.localeCompare(right))
				.map(([key, item]) => [key, canonical(item)])
		)
	return value
}

function fingerprint(value: unknown): string {
	try {
		return createHash('sha256')
			.update(mongo.BSON.serialize({ value: canonical(value) }))
			.digest('hex')
	} catch {
		throw new Error('Invalid BSON backup document')
	}
}

function emptyReport(): MongoCollectionReport {
	return { source: 0, destination: 0, inserted: 0, matched: 0, missing: 0, conflicts: 0 }
}

function bsonSize(document: MongoImportDocument): number {
	try {
		return mongo.BSON.calculateObjectSize(document)
	} catch {
		throw new Error('Invalid BSON backup document')
	}
}

function resolveBudget(override: Partial<MongoTransactionBudget> = {}): MongoTransactionBudget {
	const budget = { ...MONGO_TRANSACTION_BUDGET }
	for (const field of Object.keys(override) as (keyof MongoTransactionBudget)[]) {
		const value = override[field]
		if (
			!Object.hasOwn(MONGO_TRANSACTION_BUDGET, field) ||
			typeof value !== 'number' ||
			!Number.isSafeInteger(value) ||
			value < 1 ||
			value > MONGO_TRANSACTION_BUDGET[field]
		)
			throw new Error('Invalid Mongo transaction budget')
		budget[field] = value
	}
	return budget
}

/** Applies the approved scope decision: the `user` collection is never imported or reconciled. */
export function selectImportableMongoCollections(names: string[]): MongoBackupCollection[] {
	const selectedNames = names.filter((name) => name !== 'user')
	if (
		new Set(selectedNames).size !== selectedNames.length ||
		selectedNames.some((name) => !Object.hasOwn(REQUIRED_INDEXES, name))
	)
		throw new Error('Unsupported or duplicate Mongo backup collection')
	return selectedNames as MongoBackupCollection[]
}

function validateSelection(selection: MongoSelection): void {
	if (!selection || !Array.isArray(selection.moNumbers) || !Array.isArray(selection.poNumbers))
		throw new Error('Invalid Mongo selection')
	for (const values of [selection.moNumbers, selection.poNumbers]) {
		if (
			values.length > 10_000 ||
			new Set(values).size !== values.length ||
			values.some(
				(value) =>
					typeof value !== 'string' ||
					value.length < 1 ||
					value.length > 128 ||
					value.trim() !== value ||
					Array.from(value).some((character) => character.charCodeAt(0) < 32)
			)
		)
			throw new Error('Invalid Mongo selection')
	}
	if (!selection.moNumbers.length) throw new Error('Invalid Mongo selection')
}

function assertPackingScope(value: unknown, approved: Set<string>): void {
	if (value === undefined) return
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Mongo packing metadata')
	if (Object.keys(value).some((mo) => !approved.has(mo))) throw new Error('Mongo selection crosses approved scope')
}

function selected(
	name: MongoBackupCollection,
	document: MongoImportDocument,
	moNumbers: Set<string>,
	poNumbers: Set<string>
): boolean {
	if (!document || typeof document !== 'object' || Array.isArray(document))
		throw new Error('Invalid BSON backup document')
	const byPo = name === 'purchase_orders' || name === 'daily_po_shipping_progress'
	if (!(byPo ? poNumbers.has(document.po as string) : moNumbers.has(document.mo_no as string))) return false
	if (document.po !== undefined && document.po !== null && !poNumbers.has(document.po as string))
		throw new Error('Mongo selection crosses approved scope')
	if (byPo) {
		assertPackingScope(document.packing, moNumbers)
		assertPackingScope(
			document.shipping_progress && name === 'daily_po_shipping_progress' ? document.shipping_progress : undefined,
			moNumbers
		)
		if (document.transaction_history !== undefined) {
			if (
				!document.transaction_history ||
				typeof document.transaction_history !== 'object' ||
				Array.isArray(document.transaction_history)
			)
				throw new Error('Invalid Mongo transaction metadata')
			for (const transaction of Object.values(document.transaction_history)) {
				if (!transaction || typeof transaction !== 'object' || Array.isArray(transaction))
					throw new Error('Invalid Mongo transaction metadata')
				assertPackingScope((transaction as MongoImportDocument).packing, moNumbers)
			}
		}
	}
	return true
}

function keys(name: MongoBackupCollection, document: MongoImportDocument): MongoImportDocument[] {
	const fields = ['_id', ...Object.keys(REQUIRED_INDEXES[name].key)]
	if (fields.some((field) => document[field] === undefined || document[field] === null))
		throw new Error('Missing Mongo backup key')
	const id = document._id
	if (
		!(
			(typeof id === 'string' && id.length > 0) ||
			(typeof id === 'number' && Number.isFinite(id)) ||
			id instanceof mongo.ObjectId ||
			id instanceof mongo.BSON.Int32 ||
			id instanceof mongo.BSON.Long ||
			id instanceof mongo.BSON.Double ||
			id instanceof mongo.BSON.Decimal128 ||
			id instanceof mongo.BSON.Binary ||
			id instanceof mongo.BSON.Timestamp ||
			id instanceof Date
		) ||
		fields.slice(1).some((field) => typeof document[field] !== 'string' || !document[field])
	)
		throw new Error('Invalid Mongo backup key')
	return [
		{ _id: document._id },
		Object.fromEntries(Object.keys(REQUIRED_INDEXES[name].key).map((field) => [field, document[field]]))
	]
}

function indexSignature(index: MongoImportIndex): string {
	if (index.expireAfterSeconds !== undefined) throw new Error('Unapproved Mongo TTL index')
	if (index.collation !== undefined && typeof index.collation.locale !== 'string')
		throw new Error('Invalid Mongo collation metadata')
	if (
		typeof index.name !== 'string' ||
		!index.name ||
		!index.key ||
		Object.keys(index.key).length === 0 ||
		Object.entries(index.key).some(
			([field, order]) => !field || field.startsWith('$') || (order !== 1 && order !== -1)
		)
	)
		throw new Error('Invalid Mongo index metadata')
	return fingerprint({
		key: Object.entries(index.key),
		unique: index.name === '_id_' ? true : (index.unique ?? false),
		sparse: index.sparse ?? false,
		partialFilterExpression: index.partialFilterExpression ?? null,
		collation: index.collation ?? null,
		expireAfterSeconds: index.expireAfterSeconds ?? null
	})
}

// Import never performs DDL. Missing schema/indexes require a separately reviewed
// provisioning step; a Mongo data transaction cannot prove rollback of index creation.
async function assertMongoCollectionSchema(
	collection: MongoImportDependencies['source']['collections'][number],
	destination: MongoImportDependencies['destination']
): Promise<void> {
	if (collection.options === undefined || !destination.collectionOptions)
		throw new Error('Mongo collection schema is not proven; controller schema review required')
	const actualOptions = await destination.collectionOptions(collection.name)
	if (actualOptions === undefined)
		throw new Error('Mongo collection schema is not proven; controller schema review required')
	if (fingerprint(actualOptions) !== fingerprint(collection.options))
		throw new Error('Incompatible Mongo collection options; controller review required')
	const expected = new Map<string, MongoImportIndex>()
	for (const index of [
		REQUIRED_INDEXES[collection.name],
		...collection.indexes,
		{ name: '_id_', key: { _id: 1 }, unique: true } as MongoImportIndex
	]) {
		const signature = indexSignature(index)
		const previous = expected.get(index.name)
		if (previous && indexSignature(previous) !== signature) throw new Error('Incompatible Mongo index')
		expected.set(index.name, index)
	}
	const actualIndexes = await destination.indexes(collection.name)
	if (new Set(actualIndexes.map((index) => index.name)).size !== actualIndexes.length)
		throw new Error('Incompatible Mongo index')
	for (const index of actualIndexes) {
		const approved = expected.get(index.name)
		if (!approved) throw new Error('Unexpected Mongo index; controller schema review required')
		if (indexSignature(index) !== indexSignature(approved)) throw new Error('Incompatible Mongo index')
	}
	if ([...expected.keys()].some((name) => !actualIndexes.some((index) => index.name === name)))
		throw new Error('Missing Mongo import index; controller schema review required')
}

// No live adapter is inferred from process.env or a URI. Until the controller reviews
// the actual selection, backup metadata and write window, one-argument use fails closed.
// Data is committed in bounded chunks (one transaction each); on any later failure the
// committed inserts are compensated exactly, otherwise controller reconciliation is required.
export async function importSelectedMongoBackup(
	selection: MongoSelection,
	dependencies?: MongoImportDependencies,
	budgetOverride?: Partial<MongoTransactionBudget>
): Promise<MongoImportReport> {
	validateSelection(selection)
	const budget = resolveBudget(budgetOverride)
	if (!dependencies) throw new Error('Reviewed Mongo import adapters are required')
	const moNumbers = new Set(selection.moNumbers)
	const poNumbers = new Set(selection.poNumbers)
	const { source, destination } = dependencies
	const safe = async () => {
		if (destination.databaseName !== 'warehouse_test') throw new Error('Unapproved Mongo import target')
		await dependencies.assertSafeTarget()
	}
	await safe()
	const report: MongoImportReport = {
		collections: { manufacturing_orders: emptyReport(), purchase_orders: emptyReport() },
		missingPurchaseOrders: 0
	}
	const prepared: {
		name: MongoBackupCollection
		schema: MongoImportDependencies['source']['collections'][number]
		documents: Map<string, string>
		counts: MongoCollectionReport
	}[] = []
	const names = new Set<string>()
	for (const collection of source.collections) {
		const { name } = collection
		if (!Object.hasOwn(REQUIRED_INDEXES, name) || names.has(name))
			throw new Error('Unsupported or duplicate Mongo backup collection')
		names.add(name)
		const counts = emptyReport()
		report.collections[name] = counts
		await safe()
		await assertMongoCollectionSchema(collection, destination)
		prepared.push({ name, schema: collection, documents: new Map(), counts })
	}
	const matches = async (
		name: MongoBackupCollection,
		document: MongoImportDocument
	): Promise<'missing' | 'match' | 'conflict'> => {
		let found = false
		for (const filter of keys(name, document)) {
			await safe()
			const existing = await destination.find(name, filter)
			if (existing.length > 1 || existing.some((row) => fingerprint(row) !== fingerprint(document)))
				return 'conflict'
			if (existing.length) found = true
		}
		return found ? 'match' : 'missing'
	}
	let estimatedBytes = 0
	for (const table of prepared) {
		const { counts } = table
		const seen = new Set<string>()
		await safe()
		for await (const document of source.open(table.name)) {
			if (!selected(table.name, document, moNumbers, poNumbers)) continue
			for (const key of keys(table.name, document)) {
				const signature = fingerprint(key)
				if (seen.has(signature)) throw new Error('Duplicate Mongo backup key')
				seen.add(signature)
			}
			table.documents.set(fingerprint(document._id), fingerprint(document))
			counts.source++
			const size = bsonSize(document)
			if (size > budget.maxBytes) throw new Error('Mongo transaction budget exceeded')
			if ((await matches(table.name, document)) === 'missing') estimatedBytes += size
		}
	}
	await safe()
	if (!destination.capacity) throw new Error('Mongo capacity is not verified')
	const available = await destination.capacity()
	if (!Number.isFinite(available) || available < 0) throw new Error('Mongo capacity is not verified')
	if (available < estimatedBytes * MONGO_CAPACITY_FACTOR)
		throw new Error('Insufficient Mongo capacity for the import budget')

	const masters = [
		{ name: 'manufacturing_orders' as const, field: 'mo_no', values: moNumbers },
		{ name: 'purchase_orders' as const, field: 'po', values: poNumbers }
	]
	// Selection values verified through imported or matching source documents only.
	const covered = new Map<MongoBackupCollection, Set<unknown>>(masters.map(({ name }) => [name, new Set()]))
	// Destination, matched and conflicts stay limited to source documents; selection coverage
	// is reported only as a missing count and never re-queries the destination.
	const verifyMasters = () => {
		for (const { name, values } of masters) {
			const counts = report.collections[name]
			if (!counts) throw new Error('Missing Mongo master report')
			const found = covered.get(name) ?? new Set()
			counts.missing = [...values].filter((value) => !found.has(value)).length
		}
		report.missingPurchaseOrders = report.collections.purchase_orders?.missing ?? 0
	}

	const committed: { name: MongoBackupCollection; document: MongoImportDocument }[] = []
	const flush = async (table: (typeof prepared)[number], chunk: MongoImportDocument[]) => {
		const local = { inserted: 0, matched: 0, conflicts: 0 }
		const inserted: MongoImportDocument[] = []
		await safe()
		await destination.transaction(async (writer) => {
			await safe()
			await assertMongoCollectionSchema(table.schema, destination)
			for (const document of chunk) {
				const status = await matches(table.name, document)
				if (status === 'conflict') {
					local.conflicts++
					continue
				}
				if (status === 'missing') {
					await safe()
					await writer.insert(table.name, document)
					inserted.push(document)
					local.inserted++
				} else local.matched++
				if ((await matches(table.name, document)) !== 'match') throw new Error('Mongo import verification failed')
				const master = masters.find(({ name }) => name === table.name)
				if (master) covered.get(master.name)?.add(document[master.field])
			}
			await safe()
		})
		for (const document of inserted) committed.push({ name: table.name, document })
		table.counts.inserted += local.inserted
		table.counts.matched += local.matched
		table.counts.conflicts += local.conflicts
		table.counts.destination += local.inserted + local.matched
	}
	const compensate = async () => {
		for (let end = committed.length; end > 0; end -= budget.maxDocuments) {
			const batch = committed.slice(Math.max(0, end - budget.maxDocuments), end).reverse()
			await safe()
			await destination.transaction(async (writer) => {
				for (const { name, document } of batch) {
					await safe()
					await writer.remove(name, document)
				}
				await safe()
			})
			committed.length = Math.max(0, end - budget.maxDocuments)
		}
	}

	try {
		for (const table of prepared) {
			const remaining = new Map(table.documents)
			const { counts } = table
			counts.matched = 0
			counts.destination = 0
			counts.conflicts = 0
			let chunk: MongoImportDocument[] = []
			let chunkBytes = 0
			for await (const document of source.open(table.name)) {
				if (!selected(table.name, document, moNumbers, poNumbers)) continue
				const id = fingerprint(document._id)
				if (remaining.get(id) !== fingerprint(document)) throw new Error('Mongo backup changed')
				remaining.delete(id)
				const size = bsonSize(document)
				if (chunk.length && (chunk.length >= budget.maxDocuments || chunkBytes + size > budget.maxBytes)) {
					await flush(table, chunk)
					chunk = []
					chunkBytes = 0
				}
				chunk.push(document)
				chunkBytes += size
				if (chunk.length >= budget.maxDocuments) {
					await flush(table, chunk)
					chunk = []
					chunkBytes = 0
				}
			}
			if (chunk.length) await flush(table, chunk)
			if (remaining.size) throw new Error('Mongo backup changed')
		}
		verifyMasters()
		for (const table of prepared) {
			await safe()
			await assertMongoCollectionSchema(table.schema, destination)
		}
	} catch (error) {
		if (!committed.length) throw error
		try {
			await compensate()
		} catch (compensationError) {
			throw new AggregateError(
				[error, compensationError],
				'Mongo import compensation failed; controller reconciliation required',
				{ cause: compensationError }
			)
		}
		throw error
	}
	return report
}

export async function* readBsonDocuments(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<MongoImportDocument> {
	const maxDocumentSize = 16 * 1024 * 1024
	let pending = Buffer.alloc(0)
	for await (const chunk of chunks) {
		if (!(chunk instanceof Uint8Array)) throw new Error('Invalid BSON backup')
		let offset = 0
		while (offset < chunk.length) {
			const required = pending.length < 4 ? 4 : pending.readInt32LE(0)
			if ((required < 5 && pending.length >= 4) || required > maxDocumentSize) throw new Error('Invalid BSON backup')
			const take = Math.min(required - pending.length, chunk.length - offset)
			pending = Buffer.concat([pending, chunk.subarray(offset, offset + take)])
			offset += take
			if (pending.length < 4) continue
			const size = pending.readInt32LE(0)
			if (size < 5 || size > maxDocumentSize) throw new Error('Invalid BSON backup')
			if (pending.length !== size) continue
			let document: MongoImportDocument
			try {
				document = mongo.BSON.deserialize(pending, { promoteValues: false, promoteLongs: false })
			} catch {
				throw new Error('Invalid BSON backup')
			}
			pending = Buffer.alloc(0)
			yield document
		}
	}
	if (pending.length) throw new Error('Invalid BSON backup')
}

function metadataObject(value: unknown): MongoImportDocument {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Mongo backup metadata')
	return value as MongoImportDocument
}

function metadataIndex(value: unknown): MongoImportIndex {
	const raw = metadataObject(value)
	const supported = [
		'name',
		'key',
		'unique',
		'sparse',
		'partialFilterExpression',
		'collation',
		'expireAfterSeconds',
		'v',
		'ns',
		'background'
	]
	if (Object.keys(raw).some((field) => !supported.includes(field))) throw new Error('Unsupported Mongo index metadata')
	const key = Object.fromEntries(
		Object.entries(metadataObject(raw.key)).map(([field, order]) => [
			field,
			order instanceof mongo.BSON.Int32 ? order.valueOf() : order
		])
	)
	const index = {
		name: raw.name,
		key,
		...Object.fromEntries(
			['unique', 'sparse', 'partialFilterExpression', 'collation', 'expireAfterSeconds']
				.filter((field) => raw[field] !== undefined)
				.map((field) => [field, raw[field]])
		)
	} as MongoImportIndex
	if (
		(index.unique !== undefined && typeof index.unique !== 'boolean') ||
		(index.sparse !== undefined && typeof index.sparse !== 'boolean')
	)
		throw new Error('Invalid Mongo index metadata')
	indexSignature(index)
	return index
}

async function assertBackupPath(file: string, directory = false): Promise<void> {
	try {
		const info = await fs.promises.lstat(file)
		if (
			info.isSymbolicLink() ||
			!(directory ? info.isDirectory() : info.isFile()) ||
			(await fs.promises.realpath(file)) !== path.resolve(file)
		)
			throw new Error()
	} catch {
		throw new Error('Invalid Mongo backup path')
	}
}

async function backupMetadata(file: string): Promise<Buffer> {
	await assertBackupPath(file)
	const info = await fs.promises.lstat(file)
	if (info.size > 1024 * 1024) throw new Error('Mongo backup metadata exceeds maximum size')
	try {
		const bytes = await fs.promises.readFile(file)
		if (bytes.length > 1024 * 1024) throw new Error()
		return bytes
	} catch {
		throw new Error('Unable to read Mongo backup metadata')
	}
}

async function* bsonChunks(file: string, hash: ReturnType<typeof createHash>): AsyncGenerator<Uint8Array> {
	await assertBackupPath(file)
	let handle: Awaited<ReturnType<typeof fs.promises.open>> | undefined
	let stream: fs.ReadStream | undefined
	try {
		handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
		stream = handle.createReadStream({ autoClose: false })
		for await (const chunk of stream) {
			if (!Buffer.isBuffer(chunk)) throw new Error()
			hash.update(chunk)
			yield chunk
		}
	} catch {
		throw new Error('Unable to stream Mongo BSON backup')
	} finally {
		stream?.destroy()
		await handle?.close()
	}
}

export async function openMongoBackupSource(
	directory: string,
	collections: MongoBackupCollection[]
): Promise<MongoImportDependencies['source']> {
	if (!path.isAbsolute(directory)) throw new Error('Mongo backup directory must be absolute')
	if (
		!collections.length ||
		new Set(collections).size !== collections.length ||
		collections.some((name) => !Object.hasOwn(REQUIRED_INDEXES, name))
	)
		throw new Error('Unsupported or duplicate Mongo backup collection')
	await assertBackupPath(directory, true)
	const snapshots = new Map<
		MongoBackupCollection,
		{ file: string; metadataFile: string; metadataHash: string; bsonHash: string }
	>()
	const descriptors: MongoImportDependencies['source']['collections'] = []
	for (const name of collections) {
		const file = path.join(directory, `${name}.bson`)
		const metadataFile = path.join(directory, `${name}.metadata.json`)
		const metadataBytes = await backupMetadata(metadataFile)
		let metadata: MongoImportDocument
		try {
			metadata = metadataObject(mongo.BSON.EJSON.parse(metadataBytes.toString('utf8'), { relaxed: false }))
		} catch {
			throw new Error('Invalid Mongo backup metadata')
		}
		if (
			(metadata.collectionName !== undefined && metadata.collectionName !== name) ||
			!Array.isArray(metadata.indexes)
		)
			throw new Error('Invalid Mongo backup metadata')
		const indexes = metadata.indexes.map(metadataIndex)
		if (new Set(indexes.map((index) => index.name)).size !== indexes.length)
			throw new Error('Duplicate Mongo backup index')
		descriptors.push({ name, indexes, options: metadataObject(metadata.options) })
		const hash = createHash('sha256')
		for await (const chunk of bsonChunks(file, hash)) void chunk
		snapshots.set(name, {
			file,
			metadataFile,
			metadataHash: createHash('sha256').update(metadataBytes).digest('hex'),
			bsonHash: hash.digest('hex')
		})
	}
	return {
		collections: descriptors,
		async *open(name) {
			const snapshot = snapshots.get(name)
			if (!snapshot) throw new Error('Unapproved Mongo backup collection')
			await assertBackupPath(directory, true)
			const metadata = await backupMetadata(snapshot.metadataFile)
			if (createHash('sha256').update(metadata).digest('hex') !== snapshot.metadataHash)
				throw new Error('Mongo backup metadata changed')
			const hash = createHash('sha256')
			for await (const document of readBsonDocuments(bsonChunks(snapshot.file, hash))) yield document
			if (hash.digest('hex') !== snapshot.bsonHash) throw new Error('Mongo BSON backup checksum changed')
		}
	}
}

export type MongoBackupImportOptions = {
	directory: string
	collections: MongoBackupCollection[]
	uri?: string
}

async function mongoOperation<T>(message: string, operation: () => Promise<T>): Promise<T> {
	try {
		return await operation()
	} catch {
		// Driver duplicate-key/validation errors can embed complete operational records.
		throw new Error(message)
	}
}

export async function createMongoBackupImportDependencies(
	options: MongoBackupImportOptions
): Promise<MongoImportDependencies & { close(): Promise<void> }> {
	// The Docker guard is fixed: the host-issued runner attestation, never a caller callback.
	if ('assertDockerIdentity' in options) throw new Error('Caller-supplied Docker guard is not accepted')
	const uri =
		options.uri ?? 'mongodb://127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019/warehouse_test?replicaSet=fg_test'
	const environment = async () => {
		assertIsolatedMongoImportTarget(uri)
		return assertRunnerWriteTarget()
	}
	await environment()
	const source = await openMongoBackupSource(options.directory, [...options.collections])
	const client = new mongo.MongoClient(uri, {
		promoteValues: false,
		promoteLongs: false,
		retryWrites: false,
		serverSelectionTimeoutMS: 5000
	})
	let session: mongo.ClientSession | undefined
	let closed = false
	const database = client.db('warehouse_test')
	const safe = async () => {
		if (closed) throw new Error('Mongo import connection is closed')
		const attestation = await environment()
		if (database.databaseName !== 'warehouse_test') throw new Error('Unapproved Mongo import target')
		const identity = await mongoOperation('Mongo identity read failed', () => database.command({ hello: 1 }))
		assertIsolatedMongoImportIdentity(identity as Parameters<typeof assertIsolatedMongoImportIdentity>[0])
		const host = (await mongoOperation('Mongo identity read failed', () => database.command({ hostInfo: 1 }))) as {
			system?: { hostname?: unknown }
		}
		if (typeof host.system?.hostname !== 'string' || host.system.hostname !== attestation.hostname)
			throw new Error('Unexpected MongoDB test host identity')
	}
	try {
		await environment()
		await mongoOperation('Mongo test connection failed', () => client.connect())
		await safe()
	} catch (error) {
		await mongoOperation('Mongo connection cleanup failed', () => client.close())
		throw error
	}
	const checkName = (name: MongoBackupCollection) => {
		if (!Object.hasOwn(REQUIRED_INDEXES, name)) throw new Error('Unapproved Mongo collection')
	}
	const collectionOptions = async (name: MongoBackupCollection) => {
		checkName(name)
		await safe()
		const collections = await mongoOperation('Mongo collection metadata read failed', () =>
			database.listCollections({ name }, { nameOnly: false }).toArray()
		)
		const current = collections.find((entry) => entry.name === name)
		return current ? metadataObject(current.options ?? {}) : undefined
	}
	const readIndexes = async (name: MongoBackupCollection) => {
		checkName(name)
		await safe()
		const indexes = await mongoOperation('Mongo index metadata read failed', () =>
			database.collection(name).listIndexes().toArray()
		)
		return indexes.map(metadataIndex)
	}
	const destination: MongoImportDependencies['destination'] = {
		databaseName: database.databaseName,
		collectionOptions,
		indexes: readIndexes,
		capacity: async () => {
			await safe()
			const stats = (await mongoOperation('Mongo capacity read failed', () => database.command({ dbStats: 1 }))) as {
				fsTotalSize?: unknown
				fsUsedSize?: unknown
			}
			const free = Number(stats.fsTotalSize) - Number(stats.fsUsedSize)
			if (
				typeof stats.fsTotalSize !== 'number' ||
				typeof stats.fsUsedSize !== 'number' ||
				!Number.isFinite(free) ||
				free < 0
			)
				throw new Error('Mongo capacity is not verified')
			return free
		},
		find: async (name, filter) => {
			checkName(name)
			const allowed = ['_id', ...Object.keys(REQUIRED_INDEXES[name].key)]
			if (!Object.keys(filter).length || Object.keys(filter).some((field) => !allowed.includes(field)))
				throw new Error('Unapproved Mongo import filter')
			for (const [field, value] of Object.entries(filter)) {
				if (field === '_id')
					keys(name, { ...Object.fromEntries(allowed.map((key) => [key, 'validation'])), _id: value })
				else if (typeof value !== 'string' || !value) throw new Error('Invalid Mongo backup key')
			}
			await safe()
			return mongoOperation('Mongo import read failed', () =>
				database.collection(name).find(filter, { session }).limit(2).toArray()
			)
		},
		transaction: async (work) => {
			if (session) throw new Error('Mongo import transaction is already active')
			await safe()
			const current = client.startSession()
			const insertedByCollection = new Map<MongoBackupCollection, number>()
			const startedAt = Date.now()
			let documents = 0
			let bytes = 0
			const withinBudget = (nextDocuments = 0, nextBytes = 0) => {
				if (
					documents + nextDocuments > MONGO_TRANSACTION_BUDGET.maxDocuments ||
					bytes + nextBytes > MONGO_TRANSACTION_BUDGET.maxBytes ||
					Date.now() - startedAt > MONGO_TRANSACTION_BUDGET.maxMilliseconds
				)
					throw new Error('Mongo transaction budget exceeded')
				documents += nextDocuments
				bytes += nextBytes
			}
			const approved = (name: MongoBackupCollection) => {
				if (session !== current) throw new Error('Mongo import transaction is not active')
				const descriptor = source.collections.find((entry) => entry.name === name)
				if (!descriptor) throw new Error('Unapproved Mongo collection')
				return descriptor
			}
			session = current
			try {
				current.startTransaction({
					readConcern: { level: 'snapshot' },
					writeConcern: { w: 'majority' },
					readPreference: 'primary'
				})
				await work({
					insert: async (name, document) => {
						const descriptor = approved(name)
						keys(name, document)
						withinBudget(1, bsonSize(document))
						await safe()
						const inserted = insertedByCollection.get(name) ?? 0
						// This is a bounded checkpoint, not a DDL lock or proof against
						// transient changes restored between checks. Live Docker guarding
						// and a controller-controlled write window remain prerequisites.
						if (inserted % 500 === 0) await assertMongoCollectionSchema(descriptor, destination)
						await safe()
						await mongoOperation('Mongo insert failed', () =>
							database.collection(name).insertOne(document, { session: current })
						)
						insertedByCollection.set(name, inserted + 1)
					},
					remove: async (name, document) => {
						approved(name)
						keys(name, document)
						withinBudget(1, bsonSize(document))
						await safe()
						const found = await mongoOperation('Mongo import read failed', () =>
							database.collection(name).find({ _id: document._id }, { session: current }).limit(2).toArray()
						)
						if (found.length !== 1 || fingerprint(found[0]) !== fingerprint(document))
							throw new Error('Mongo compensation target changed; controller reconciliation required')
						withinBudget()
						await safe()
						const result = await mongoOperation(
							'Mongo compensation failed; controller reconciliation required',
							() => database.collection(name).deleteOne({ _id: document._id }, { session: current })
						)
						if (result.deletedCount !== 1)
							throw new Error('Mongo compensation target changed; controller reconciliation required')
					}
				})
				withinBudget()
				await safe()
				for (const descriptor of source.collections) await assertMongoCollectionSchema(descriptor, destination)
				withinBudget()
				await safe()
				await mongoOperation('Mongo commit failed; controller reconciliation required', () =>
					current.commitTransaction()
				)
			} catch (error) {
				if (current.inTransaction())
					await mongoOperation('Mongo rollback failed; controller reconciliation required', () =>
						current.abortTransaction()
					)
				throw error
			} finally {
				session = undefined
				await mongoOperation('Mongo session cleanup failed', () => current.endSession())
			}
		}
	}
	return {
		source,
		assertSafeTarget: safe,
		destination,
		close: async () => {
			if (session) throw new Error('Cannot close an active Mongo import transaction')
			if (!closed) {
				closed = true
				await mongoOperation('Mongo connection cleanup failed', () => client.close())
			}
		}
	}
}
