import { mongo } from 'mongoose'
import { withMongo } from '../mongo'

afterEach(() => jest.restoreAllMocks())

it('uses only direct loopback connections even if replica discovery advertises remote hosts', async () => {
	const direct: boolean[] = []
	jest.spyOn(mongo.MongoClient.prototype, 'connect').mockImplementation(async function (this: mongo.MongoClient) {
		direct.push(this.options.directConnection)
		return this
	})
	jest.spyOn(mongo.MongoClient.prototype, 'close').mockResolvedValue(undefined)
	jest.spyOn(mongo.Db.prototype, 'command').mockResolvedValue({
		isWritablePrimary: true,
		setName: 'rs0',
		hosts: ['external.example:27017']
	})
	expect(await withMongo('fixture', async ({ db }) => db.databaseName)).toBe('fixture')
	expect(direct).toEqual([true])
})

it('selects a local primary and closes rejected members without running the operation there', async () => {
	jest.spyOn(mongo.MongoClient.prototype, 'connect').mockImplementation(async function (this: mongo.MongoClient) {
		return this
	})
	const close = jest.spyOn(mongo.MongoClient.prototype, 'close').mockResolvedValue(undefined)
	jest
		.spyOn(mongo.Db.prototype, 'command')
		.mockResolvedValueOnce({ isWritablePrimary: false, setName: 'rs0' })
		.mockResolvedValueOnce({ isWritablePrimary: true, setName: 'rs0' })
	let operations = 0
	expect(
		await withMongo('fixture', async () => {
			operations++
			return 'done'
		})
	).toBe('done')
	expect(operations).toBe(1)
	expect(close).toHaveBeenCalledTimes(2)
})
