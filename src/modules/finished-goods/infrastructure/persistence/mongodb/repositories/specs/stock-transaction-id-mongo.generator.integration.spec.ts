import mongoose from 'mongoose'
import { randomUUID } from 'node:crypto'

import { stockTransactionIdKey } from '@modules/finished-goods/domain/value-objects/stock-transaction-id'
import { assertIsolatedRuntime } from '../../../../../../../../test/finished-goods/support/isolated-runtime'
import {
	StockTransactionSequence,
	StockTransactionSequenceSchema
} from '../../schemas/stock-transaction-sequence.schema'
import { StockTransactionIdMongoGenerator } from '../stock-transaction-id-mongo.generator'

const uri = 'mongodb://127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019/?replicaSet=fg_test'

const integration = process.env.RUN_ISOLATED_INTEGRATION_TESTS === '1' ? describe : describe.skip

integration('StockTransactionIdMongoGenerator with MongoDB', () => {
	it('allocates distinct consecutive IDs across instances under concurrent initial upserts', async () => {
		assertIsolatedRuntime()
		const date = new Date('2025-01-15T12:00:00Z')
		const key = stockTransactionIdKey('stock_in', date)
		const connection = await mongoose
			.createConnection(uri, { dbName: `stock_tx_id_${randomUUID().replaceAll('-', '')}_test` })
			.asPromise()
		try {
			const model = connection.model(StockTransactionSequence.name, StockTransactionSequenceSchema)
			const first = new StockTransactionIdMongoGenerator(model)
			const second = new StockTransactionIdMongoGenerator(model)
			const ids = await Promise.all(
				Array.from({ length: 100 }, (_, index) => (index % 2 ? first : second).nextId('stock_in', date))
			)

			expect(new Set(ids).size).toBe(100)
			expect(ids.map((id) => Number(id.split('-')[2])).sort((a, b) => a - b)).toEqual(
				Array.from({ length: 100 }, (_, index) => index + 1)
			)
			expect(new Set(ids.map((id) => id.slice(0, 9))).size).toBe(1)
		} finally {
			await connection.model(StockTransactionSequence.name).deleteOne({ _id: key })
			await connection.close()
		}
	})
})
