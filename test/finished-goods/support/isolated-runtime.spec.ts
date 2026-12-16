import sql from 'mssql'
import fs from 'node:fs'
import os from 'node:os'

import {
	assertIsolatedMongoImportIdentity,
	assertIsolatedMongoImportTarget,
	assertIsolatedRuntime,
	assertIsolatedSqlImportIdentity,
	assertIsolatedSqlImportTarget
} from './isolated-runtime'
import { connectTestSql, MssqlImportTransaction } from './sql-jsonl-mssql'

// Synthetic driver: the guarded handle is obtained through connectTestSql, never by constructing a pool.
jest.mock('mssql', () => {
	class Request {
		input() {
			return this
		}
		async query() {
			return { recordset: [{ database: 'finished_goods_test', machineName: 'aaaaaaaaaaaa' }] }
		}
	}
	class Transaction {
		async begin() {}
		async commit() {}
		async rollback() {}
	}
	class ConnectionPool {
		connected = false
		async connect() {
			this.connected = true
			return this
		}
		request() {
			return new Request()
		}
		async close() {
			this.connected = false
		}
	}
	const driver = {
		Request,
		Transaction,
		ConnectionPool,
		NVarChar: () => ({}),
		MAX: -1,
		ISOLATION_LEVEL: { SERIALIZABLE: 4 }
	}
	return { __esModule: true, default: driver, ...driver }
})

// Only the host attestation is synthetic; the runner isolation checks stay real.
jest.mock('./test-environment', () => ({
	assertRunnerWriteTarget: () => ({
		version: 2,
		project: 'finished-goods-test-123',
		gatewayId: `aaaaaaaaaaaa${'0'.repeat(52)}`,
		runnerId: 'b'.repeat(64),
		hostname: 'aaaaaaaaaaaa',
		issuedAt: '2026-12-09T08:00:00.000Z',
		expiresAt: '2026-12-09T08:15:00.000Z',
		signature: `${'A'.repeat(86)}==`
	})
}))

describe('isolated test runner', () => {
	beforeEach(() => {
		jest.spyOn(os, 'platform').mockReturnValue('linux')
		jest.spyOn(fs, 'existsSync').mockReturnValue(true)
		jest.spyOn(fs, 'readFileSync').mockReturnValue('Iface Destination Gateway Flags\n')
		jest.spyOn(os, 'networkInterfaces').mockReturnValue({ lo: [{ address: '127.0.0.1', internal: true }] } as never)
	})
	afterEach(() => jest.restoreAllMocks())

	it('accepts a container with only loopback and no routes', () => {
		expect(() => assertIsolatedRuntime()).not.toThrow()
	})

	it('rejects a host process even if it has no external interfaces', () => {
		jest.spyOn(fs, 'existsSync').mockReturnValue(false)
		expect(() => assertIsolatedRuntime()).toThrow('Test runner must be inside a Linux container')
	})

	it('rejects an external network interface', () => {
		jest.spyOn(os, 'networkInterfaces').mockReturnValue({
			lo: [{ address: '127.0.0.1', internal: true }],
			eth0: [{ address: '192.0.2.1', internal: false }]
		} as never)
		expect(() => assertIsolatedRuntime()).toThrow('Test runner must have only loopback interfaces')
	})

	it('rejects a network route even if only loopback is visible', () => {
		jest.spyOn(fs, 'readFileSync').mockReturnValue('Iface Destination Gateway Flags\neth0 00000000 0100007F 0003\n')
		expect(() => assertIsolatedRuntime()).toThrow('Test runner must not have network routes')
	})

	it('refuses to commit an import if the runner loses isolation before commit', async () => {
		let routes = 'Iface Destination Gateway Flags\n'
		jest
			.spyOn(fs, 'readFileSync')
			.mockImplementation((file: fs.PathOrFileDescriptor) =>
				file === '/run/secrets/finished_goods_test_sa_password' ? 'synthetic-unused\n' : routes
			)
		const commit = jest.spyOn(sql.Transaction.prototype, 'commit').mockImplementation(() => Promise.resolve())
		const connection = await connectTestSql('finished_goods_test')
		const transaction = new MssqlImportTransaction(
			connection,
			{ database: 'DV_DATA_LAKE', table: 'dv_rfidreader', count: 0 },
			[{ name: 'id', type: 'int', maxLength: 4, precision: 10, scale: 0, identity: true }]
		)
		await transaction.begin()
		routes = 'Iface Destination Gateway Flags\neth0 00000000 0100007F 0003\n'

		await expect(transaction.commit()).rejects.toThrow('Test runner must not have network routes')
		expect(commit).not.toHaveBeenCalled()
	})

	it.each([
		{ host: '192.0.2.1', port: 1433, database: 'finished_goods_test' },
		{ host: '127.0.0.1', port: 1434, database: 'finished_goods_test' },
		{ host: '127.0.0.1', port: 1433, database: 'production_test' }
	])('rejects an incorrect SQL import target before connecting: %j', (target) => {
		const connect = jest.fn()
		expect(() => {
			assertIsolatedSqlImportTarget(target)
			connect()
		}).toThrow('Unapproved SQL import target')
		expect(connect).not.toHaveBeenCalled()
	})

	it('rejects an incorrect Mongo replica target before connecting', () => {
		const connect = jest.fn()
		expect(() => {
			assertIsolatedMongoImportTarget(
				'mongodb://127.0.0.1:27017,127.0.0.1:27018,192.0.2.1:27019/warehouse_test?replicaSet=fg_test'
			)
			connect()
		}).toThrow('Unapproved MongoDB import target')
		expect(connect).not.toHaveBeenCalled()
	})

	it('rejects a SQL endpoint with the wrong identity before writing', () => {
		const write = jest.fn()
		expect(() => {
			assertIsolatedSqlImportIdentity(
				{ database: 'finished_goods_test', machineName: '123456789abc' },
				'finished_goods_test',
				'abcdef012345'
			)
			write()
		}).toThrow('Unexpected SQL test endpoint identity')
		expect(write).not.toHaveBeenCalled()
	})

	it('rejects an unexpected Mongo replica membership before writing', () => {
		const write = jest.fn()
		expect(() => {
			assertIsolatedMongoImportIdentity({
				setName: 'fg_test',
				hosts: ['127.0.0.1:27017', '127.0.0.1:27018', '192.0.2.1:27019'],
				me: '127.0.0.1:27017',
				isWritablePrimary: true
			})
			write()
		}).toThrow('Unexpected MongoDB test replica identity')
		expect(write).not.toHaveBeenCalled()
	})

	it('accepts the isolated importer targets and the verified SQL endpoint identity', () => {
		for (const database of ['finished_goods_test', 'wuerp_vnrd_test', 'syscloud_vn_test']) {
			expect(() => assertIsolatedSqlImportTarget({ host: '127.0.0.1', port: 1433, database })).not.toThrow()
		}
		expect(() =>
			assertIsolatedMongoImportTarget(
				'mongodb://127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019/warehouse_test?replicaSet=fg_test'
			)
		).not.toThrow()
		expect(() =>
			assertIsolatedSqlImportIdentity(
				{ database: 'finished_goods_test', machineName: 'abcdef012345' },
				'finished_goods_test',
				'abcdef012345'
			)
		).not.toThrow()
		expect(() =>
			assertIsolatedMongoImportIdentity({
				setName: 'fg_test',
				hosts: ['127.0.0.1:27017', '127.0.0.1:27018', '127.0.0.1:27019'],
				me: '127.0.0.1:27017',
				isWritablePrimary: true
			})
		).not.toThrow()
	})
})
