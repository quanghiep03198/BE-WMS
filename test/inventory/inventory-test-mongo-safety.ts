export function assertInventoryTestMongoUri(uri: string): void {
	if (uri !== 'mongodb://127.0.0.1:27017/data_warehouse_test?directConnection=true')
		throw new Error('Unsafe inventory test MongoDB URI')
}
