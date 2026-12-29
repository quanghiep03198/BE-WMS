try {
	rs.status()
	print('Replica set already initialized')
} catch (e) {
	if (e.codeName !== 'NotYetInitialized') throw e
	rs.initiate({
		_id: 'rs0',
		members: [
			{ _id: 0, host: 'mongo-primary:27017', priority: 2 },
			{ _id: 1, host: 'mongo-secondary:27018', priority: 1 },
			{ _id: 2, host: 'mongo-arbiter:27019', arbiterOnly: true }
		]
	})
}

while (!db.hello().isWritablePrimary) sleep(1000)
print('Primary is ready')
