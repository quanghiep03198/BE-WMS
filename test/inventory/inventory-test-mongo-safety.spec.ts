import { assertInventoryTestMongoUri } from './inventory-test-mongo-safety'

describe('inventory test database safety', () => {
	it.each([
		'mongodb://example.com:27017/data_warehouse_test?directConnection=true',
		'mongodb://127.0.0.1:27018/data_warehouse_test?directConnection=true',
		'mongodb://127.0.0.1:27017/production?directConnection=true',
		'mongodb://user:password@127.0.0.1:27017/data_warehouse_test?directConnection=true',
		'mongodb://127.0.0.1:27017/data_warehouse_test'
	])('rejects unapproved MongoDB endpoint %s', (uri) => {
		expect(() => assertInventoryTestMongoUri(uri)).toThrow('Unsafe inventory test MongoDB URI')
	})

	it('accepts only the approved local test database endpoint', () => {
		expect(() =>
			assertInventoryTestMongoUri('mongodb://127.0.0.1:27017/data_warehouse_test?directConnection=true')
		).not.toThrow()
	})
})
