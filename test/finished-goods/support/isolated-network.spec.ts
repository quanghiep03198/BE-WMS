import childProcess from 'node:child_process'
import os from 'node:os'

import { validateIsolatedNetwork } from './isolated-network'

const project = 'finished-goods-test-contract'
const names = {
	project,
	gateway: 'gateway-id',
	mongoMembers: ['mongo1-id', 'mongo2-id', 'mongo3-id'],
	mssql: 'mssql-id',
	redis: 'redis-id',
	runner: 'runner-id'
}

type Inspection = {
	Id: string
	Hostname: string
	Running: boolean
	Labels: Record<string, string>
	NetworkMode: string
	Privileged: boolean
	CapAdd: string[] | null
	PidMode: string
	IpcMode: string
	Ports: Record<string, unknown>
	Networks: Record<string, unknown>
	MountTypes: string[]
}

type BindMount = { Type: string; Source: string; Destination: string; RW: boolean }
const approvedBinds: BindMount[] = [
	{
		Type: 'bind',
		Source: 'C:\\Users\\tester\\AppData\\Local\\finished-goods-test\\runner-guard',
		Destination: '/run/finished-goods-guard',
		RW: false
	},
	{
		Type: 'bind',
		Source: 'E:\\Projects\\i-wms\\server\\.private\\finished_goods_test_sa_password',
		Destination: '/run/secrets/finished_goods_test_sa_password',
		RW: false
	}
]

function inspections(): Inspection[] {
	return ['gateway', 'mongo1', 'mongo2', 'mongo3', 'mssql', 'redis', 'runner'].map((service) => ({
		Id: `${service}-id`,
		Hostname: 'isolated-gateway',
		Running: true,
		Labels: { 'com.docker.compose.project': project, 'com.docker.compose.service': service },
		NetworkMode: service === 'gateway' ? 'none' : 'container:gateway-id',
		Privileged: false,
		CapAdd: null,
		PidMode: '',
		IpcMode: 'private',
		Ports: {},
		Networks: service === 'gateway' ? { none: {} } : {},
		MountTypes: []
	}))
}

describe('isolated Docker namespace validation', () => {
	beforeEach(() => {
		jest.replaceProperty(process, 'env', {
			...process.env,
			LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
			FINISHED_GOODS_TEST_GUARD_DIR: approvedBinds[0].Source,
			FINISHED_GOODS_TEST_SA_PASSWORD_FILE: approvedBinds[1].Source
		})
		jest.spyOn(os, 'platform').mockReturnValue('win32')
		jest.spyOn(childProcess, 'execFileSync').mockImplementation(() => {
			throw new Error('Unexpected Docker invocation')
		})
	})
	afterEach(() => jest.restoreAllMocks())

	function inspect(result: ReturnType<typeof inspections>) {
		jest.spyOn(childProcess, 'execFileSync').mockImplementation((_file, args) => {
			if (Array.isArray(args) && args.includes('ps')) return Buffer.from(result.map((item) => item.Id).join('\n'))
			if (Array.isArray(args) && args.includes('--format') && args.some((arg) => String(arg).includes('"Mounts"')))
				return Buffer.from(
					result.map(({ Id, NetworkMode }) => JSON.stringify({ Id, NetworkMode, Mounts: [] })).join('\n')
				)
			return Buffer.from(result.map((item) => JSON.stringify(item)).join('\n'))
		})
	}

	it('accepts distinct test containers sharing a network-less gateway', () => {
		inspect(inspections())
		expect(() => validateIsolatedNetwork(names)).not.toThrow()
	})

	function inspectBinds(
		binds: BindMount[],
		options: { owner?: number; inventoryBinds?: BindMount[]; sharedSource?: string } = {}
	) {
		const result = inspections().map((item) => ({ ...item, BindMounts: [] as BindMount[] }))
		const owner = options.owner ?? 6
		result[owner].MountTypes = binds.map(() => 'bind')
		result[owner].BindMounts = binds
		jest.spyOn(childProcess, 'execFileSync').mockImplementation((_file, args) => {
			const inventory = result.map(({ Id, NetworkMode }, index) => ({
				Id,
				NetworkMode,
				Mounts: index === owner ? (options.inventoryBinds ?? binds) : []
			}))
			if (options.sharedSource)
				inventory.push({
					Id: 'other-id',
					NetworkMode: 'none',
					Mounts: [{ ...approvedBinds[0], Source: options.sharedSource }]
				})
			if (Array.isArray(args) && args.includes('ps')) return Buffer.from(inventory.map((item) => item.Id).join('\n'))
			if (Array.isArray(args) && args.some((arg) => String(arg).includes('"Mounts"')))
				return Buffer.from(inventory.map((item) => JSON.stringify(item)).join('\n'))
			return Buffer.from(result.map((item) => JSON.stringify(item)).join('\n'))
		})
	}

	it('accepts only the approved read-only guard directory and SQL secret on the runner', () => {
		inspectBinds(approvedBinds)
		expect(() => validateIsolatedNetwork(names)).not.toThrow()
	})

	it('accepts Docker Desktop host-path spelling of those exact sources', () => {
		inspectBinds([
			{
				...approvedBinds[0],
				Source: '/run/desktop/mnt/host/c/Users/tester/AppData/Local/finished-goods-test/runner-guard'
			},
			{
				...approvedBinds[1],
				Source: '/run/desktop/mnt/host/e/Projects/i-wms/server/.private/finished_goods_test_sa_password'
			}
		])
		expect(() => validateIsolatedNetwork(names)).not.toThrow()
	})

	it.each([
		['writable evidence', { ...approvedBinds[0], RW: true }],
		['different guard source', { ...approvedBinds[0], Source: 'C:\\unapproved\\runner-guard' }],
		[
			'private signing key',
			{ ...approvedBinds[0], Source: 'C:\\Users\\tester\\AppData\\Local\\finished-goods-test\\keys' }
		],
		['different destination', { ...approvedBinds[0], Destination: '/workspace/guard' }],
		[
			'nested mount over public key',
			{ ...approvedBinds[0], Destination: '/run/finished-goods-guard/attestation-ed25519.pub.pem' }
		],
		['unknown bind', { ...approvedBinds[0], Destination: '/workspace' }]
	])('rejects %s', (_description, bind) => {
		inspectBinds([bind, approvedBinds[1]])
		expect(() => validateIsolatedNetwork(names)).toThrow('Container has an unsafe mount')
	})

	it.each([0, 1, 4, 5])('rejects approved paths mounted by service index %i instead of the runner', (owner) => {
		inspectBinds(approvedBinds, { owner })
		expect(() => validateIsolatedNetwork(names)).toThrow('Container has an unsafe mount')
	})

	it('rejects a writable secret', () => {
		inspectBinds([approvedBinds[0], { ...approvedBinds[1], RW: true }])
		expect(() => validateIsolatedNetwork(names)).toThrow('Container has an unsafe mount')
	})

	it('rejects duplicate guard destinations', () => {
		inspectBinds([approvedBinds[0], approvedBinds[0]])
		expect(() => validateIsolatedNetwork(names)).toThrow('Container has an unsafe mount')
	})

	it('rejects a mount changed between the two inspections', () => {
		inspectBinds(approvedBinds, { inventoryBinds: [approvedBinds[0], { ...approvedBinds[1], RW: true }] })
		expect(() => validateIsolatedNetwork(names)).toThrow('Test container mounts changed during inspection')
	})

	it.each([
		approvedBinds[0].Source,
		'C:\\Users\\tester\\AppData\\Local\\finished-goods-test',
		approvedBinds[1].Source
	])('rejects an approved bind source exposed through another container: %s', (sharedSource) => {
		inspectBinds(approvedBinds, { sharedSource })
		expect(() => validateIsolatedNetwork(names)).toThrow('Test bind source is shared with another container')
	})

	it('returns the verified SQL container identity for endpoint verification', () => {
		inspect(inspections())
		expect(validateIsolatedNetwork(names)).toEqual({ sqlContainerId: 'mssql-id', sqlHostname: 'isolated-gateway' })
	})

	it('rejects a gateway connected to another network', () => {
		const result = inspections()
		result[0].Networks = { none: {}, bridge: {} }
		inspect(result)
		expect(() => validateIsolatedNetwork(names)).toThrow('Gateway must have only the none network')
	})

	it('rejects a test container from another project before connecting', () => {
		const result = inspections()
		result[4].Labels['com.docker.compose.project'] = 'another-project'
		inspect(result)
		const connect = jest.fn()
		expect(() => {
			validateIsolatedNetwork(names)
			connect()
		}).toThrow('Container does not belong to the isolated test project')
		expect(connect).not.toHaveBeenCalled()
	})

	it('rejects a member outside the gateway namespace', () => {
		const result = inspections()
		result[2].NetworkMode = 'host'
		inspect(result)
		expect(() => validateIsolatedNetwork(names)).toThrow('Container must share the gateway network')
	})

	it('rejects host bind mounts or privileged containers', () => {
		const result = inspections()
		result[6].MountTypes = ['bind']
		inspect(result)
		expect(() => validateIsolatedNetwork(names)).toThrow('Container has an unsafe mount')
		result[6].MountTypes = []
		result[6].Privileged = true
		inspect(result)
		expect(() => validateIsolatedNetwork(names)).toThrow('Container has unsafe privileges')
	})

	it('rejects a container sharing host IPC', () => {
		const result = inspections()
		result[6].IpcMode = 'host'
		inspect(result)
		expect(() => validateIsolatedNetwork(names)).toThrow('Container has unsafe privileges')
	})

	it('rejects a test data volume also mounted by another container', () => {
		const result = inspections()
		result[1].MountTypes = ['volume']
		jest.spyOn(childProcess, 'execFileSync').mockImplementation((_file, args) => {
			if (Array.isArray(args) && args.includes('ps'))
				return Buffer.from('gateway-id\nmongo1-id\nmongo2-id\nmongo3-id\nmssql-id\nredis-id\nrunner-id\nother-id\n')
			if (Array.isArray(args) && args.includes('volume'))
				return Buffer.from(
					'{"Name":"mongo-data","Driver":"local","Options":{},"Labels":{"com.docker.volume.anonymous":""}}\n'
				)
			if (Array.isArray(args) && args.includes('other-id')) {
				const inventory = result.map(({ Id, NetworkMode }) => ({
					Id,
					NetworkMode,
					Mounts: Id === 'mongo1-id' ? [{ Type: 'volume', Name: 'mongo-data' }] : []
				}))
				inventory.push({ Id: 'other-id', NetworkMode: 'none', Mounts: [{ Type: 'volume', Name: 'mongo-data' }] })
				return Buffer.from(inventory.map((item) => JSON.stringify(item)).join('\n'))
			}
			return Buffer.from(result.map((item) => JSON.stringify(item)).join('\n'))
		})
		expect(() => validateIsolatedNetwork(names)).toThrow('Test volume is shared with another container')
	})

	it.each([
		[
			'non-local driver',
			{ Name: 'mongo-data', Driver: 'remote', Options: {}, Labels: { 'com.docker.volume.anonymous': '' } }
		],
		['unowned named volume', { Name: 'mongo-data', Driver: 'local', Options: {}, Labels: {} }],
		[
			'local driver options',
			{
				Name: 'mongo-data',
				Driver: 'local',
				Options: { device: '/shared' },
				Labels: { 'com.docker.volume.anonymous': '' }
			}
		]
	])('rejects a test volume with %s', (_description, volume) => {
		const result = inspections()
		result[1].MountTypes = ['volume']
		jest.spyOn(childProcess, 'execFileSync').mockImplementation((_file, args) => {
			if (Array.isArray(args) && args.includes('ps')) return Buffer.from(result.map((item) => item.Id).join('\n'))
			if (Array.isArray(args) && args.includes('volume')) return Buffer.from(JSON.stringify(volume))
			if (Array.isArray(args) && args.some((arg) => String(arg).includes('"Mounts"')))
				return Buffer.from(
					result
						.map(({ Id, NetworkMode }) =>
							JSON.stringify({
								Id,
								NetworkMode,
								Mounts: Id === 'mongo1-id' ? [{ Type: 'volume', Name: 'mongo-data' }] : []
							})
						)
						.join('\n')
				)
			return Buffer.from(result.map((item) => JSON.stringify(item)).join('\n'))
		})
		expect(() => validateIsolatedNetwork(names)).toThrow()
	})

	it('rejects another container attached to the test network namespace', () => {
		const result = inspections()
		jest.spyOn(childProcess, 'execFileSync').mockImplementation((_file, args) => {
			if (Array.isArray(args) && args.includes('ps'))
				return Buffer.from([...result.map((item) => item.Id), 'other-id'].join('\n'))
			if (Array.isArray(args) && args.includes('other-id')) {
				const inventory = result.map(({ Id, NetworkMode }) => ({ Id, NetworkMode, Mounts: [] }))
				inventory.push({ Id: 'other-id', NetworkMode: 'container:gateway-id', Mounts: [] })
				return Buffer.from(inventory.map((item) => JSON.stringify(item)).join('\n'))
			}
			return Buffer.from(result.map((item) => JSON.stringify(item)).join('\n'))
		})
		expect(() => validateIsolatedNetwork(names)).toThrow('Test network namespace is shared with another container')
	})
})
