import fs from 'node:fs'
import os from 'node:os'

const SQL_TEST_DATABASES = ['finished_goods_test', 'wuerp_vnrd_test', 'syscloud_vn_test']
const MONGO_TEST_URI = 'mongodb://127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019/warehouse_test?replicaSet=fg_test'
const MONGO_TEST_HOSTS = ['127.0.0.1:27017', '127.0.0.1:27018', '127.0.0.1:27019']

export function assertIsolatedRuntime(): void {
	if (os.platform() !== 'linux' || !fs.existsSync('/.dockerenv'))
		throw new Error('Test runner must be inside a Linux container')

	const interfaces = os.networkInterfaces()
	if (
		Object.keys(interfaces).length !== 1 ||
		!interfaces.lo?.length ||
		interfaces.lo.some((entry) => !entry.internal || !['127.0.0.1', '::1'].includes(entry.address))
	)
		throw new Error('Test runner must have only loopback interfaces')

	const lines = fs.readFileSync('/proc/net/route', 'utf8').trim().split(/\r?\n/)
	if (!lines[0]?.startsWith('Iface') || lines.length !== 1) throw new Error('Test runner must not have network routes')
}

export function assertIsolatedSqlImportTarget(target: { host: string; port: number; database: string }): void {
	assertIsolatedRuntime()
	if (target.host !== '127.0.0.1' || target.port !== 1433 || !SQL_TEST_DATABASES.includes(target.database))
		throw new Error('Unapproved SQL import target')
}

export function assertIsolatedMongoImportTarget(uri: string): void {
	assertIsolatedRuntime()
	if (uri !== MONGO_TEST_URI) throw new Error('Unapproved MongoDB import target')
}

export function assertIsolatedMongoImportIdentity(actual: {
	setName: string
	hosts: string[]
	me: string
	isWritablePrimary: boolean
}): void {
	assertIsolatedRuntime()
	if (
		actual.setName !== 'fg_test' ||
		actual.isWritablePrimary !== true ||
		!Array.isArray(actual.hosts) ||
		actual.hosts.length !== MONGO_TEST_HOSTS.length ||
		new Set(actual.hosts).size !== MONGO_TEST_HOSTS.length ||
		actual.hosts.some((host) => !MONGO_TEST_HOSTS.includes(host)) ||
		!MONGO_TEST_HOSTS.includes(actual.me)
	)
		throw new Error('Unexpected MongoDB test replica identity')
}

export function assertIsolatedSqlImportIdentity(
	actual: { database: string; machineName: string },
	expectedDatabase: string,
	expectedMachineName: string
): void {
	assertIsolatedRuntime()
	if (
		!SQL_TEST_DATABASES.includes(expectedDatabase) ||
		!/^[a-z0-9][a-z0-9.-]{0,62}$/.test(expectedMachineName) ||
		actual.database !== expectedDatabase ||
		actual.machineName !== expectedMachineName
	)
		throw new Error('Unexpected SQL test endpoint identity')
}
