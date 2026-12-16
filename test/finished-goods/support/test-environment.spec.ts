import childProcess from 'node:child_process'
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'

import { validateIsolatedNetwork } from './isolated-network'
import type { TestDatabaseTargets } from './test-environment'

// The runner workspace has no host-only Docker module; this virtual mock keeps the spec runnable there.
jest.mock('./isolated-network', () => ({ validateIsolatedNetwork: jest.fn() }), { virtual: true })

describe('isolated test database target validation', () => {
	function validTargets(): TestDatabaseTargets {
		return {
			mongoUri: 'mongodb://127.0.0.1:28021,127.0.0.1:28022,127.0.0.1:28023/warehouse_test?replicaSet=fg_test',
			mongoDatabase: 'warehouse_test',
			sqlConnections: [
				{ name: 'DATA_LAKE', host: '127.0.0.1', port: 24331, database: 'finished_goods_test' },
				{ name: 'SYSCLOUD', host: '127.0.0.1', port: 24331, database: 'syscloud_vn_test' },
				{ name: 'ERP', host: '127.0.0.1', port: 24331, database: 'wuerp_vnrd_test' },
				{ name: 'DATA_SOURCE_DATA_LAKE_CENTRAL', host: '127.0.0.1', port: 24331, database: 'finished_goods_test' }
			],
			redis: { host: '127.0.0.1', port: 26379, keyPrefix: 'fg-test-run:' }
		}
	}

	it('accepts explicit localhost test database targets', async () => {
		const { validateTestDatabaseTargets } = await import('./test-environment')
		expect(() => validateTestDatabaseTargets(validTargets())).not.toThrow()
	})

	it('rejects a non-local MongoDB replica member', async () => {
		const { validateTestDatabaseTargets } = await import('./test-environment')
		const targets = validTargets()
		targets.mongoUri = targets.mongoUri.replace('127.0.0.1:28023', '192.0.2.1:28023')
		expect(() => validateTestDatabaseTargets(targets)).toThrow()
	})

	it('rejects a MongoDB proxy even when all replica seeds are loopback addresses', async () => {
		const { validateTestDatabaseTargets } = await import('./test-environment')
		const targets = validTargets()
		targets.mongoUri += '&proxyHost=192.0.2.1&proxyPort=1080'
		expect(() => validateTestDatabaseTargets(targets)).toThrow('MongoDB proxy is not allowed')
	})

	it('rejects a MongoDB database without the test suffix', async () => {
		const { validateTestDatabaseTargets } = await import('./test-environment')
		const targets = validTargets()
		targets.mongoDatabase = 'warehouse'
		expect(() => validateTestDatabaseTargets(targets)).toThrow()
	})

	it('rejects a remote named MSSQL connection', async () => {
		const { validateTestDatabaseTargets } = await import('./test-environment')
		const targets = validTargets()
		targets.sqlConnections[3].host = '192.0.2.1'
		expect(() => validateTestDatabaseTargets(targets)).toThrow()
	})

	it('rejects an MSSQL database without the test suffix', async () => {
		const { validateTestDatabaseTargets } = await import('./test-environment')
		const targets = validTargets()
		targets.sqlConnections[2].database = 'wuerp_vnrd'
		expect(() => validateTestDatabaseTargets(targets)).toThrow()
	})

	it('rejects a missing named MSSQL connection', async () => {
		const { validateTestDatabaseTargets } = await import('./test-environment')
		const targets = validTargets()
		targets.sqlConnections.pop()
		expect(() => validateTestDatabaseTargets(targets)).toThrow()
	})

	it.each([
		['DATA_LAKE', 'wuerp_vnrd_test'],
		['SYSCLOUD', 'wuerp_vnrd_test'],
		['ERP', 'syscloud_vn_test'],
		['DATA_SOURCE_DATA_LAKE_CENTRAL', 'syscloud_vn_test']
	])('rejects a wrong test database for MSSQL connection %s', async (name, database) => {
		const { validateTestDatabaseTargets } = await import('./test-environment')
		const targets = validTargets()
		const connection = targets.sqlConnections.find((item) => item.name === name)
		if (!connection) throw new Error('Missing test connection')
		connection.database = database
		expect(() => validateTestDatabaseTargets(targets)).toThrow()
	})

	it('rejects a non-local Redis server or missing key prefix', async () => {
		const { validateTestDatabaseTargets } = await import('./test-environment')
		const targets = validTargets()
		targets.redis.host = '192.0.2.1'
		expect(() => validateTestDatabaseTargets(targets)).toThrow()
		targets.redis.host = '127.0.0.1'
		targets.redis.keyPrefix = ''
		expect(() => validateTestDatabaseTargets(targets)).toThrow()
	})

	describe('Docker ownership checks', () => {
		const containers = {
			project: 'finished-goods-test-123',
			gateway: 'gateway-id',
			mongoMembers: ['mongo1-id', 'mongo2-id', 'mongo3-id'],
			mssql: 'mssql-id',
			redis: 'redis-id'
		}

		function inspectedContainer(
			id: string,
			service: string,
			networkMode: string,
			ports: Record<string, Array<{ HostIp: string; HostPort: string }>> = {}
		) {
			return {
				Id: id,
				State: { Running: true },
				Config: {
					Labels: {
						'com.docker.compose.project': containers.project,
						'com.docker.compose.service': service
					}
				},
				HostConfig: { NetworkMode: networkMode },
				NetworkSettings: { Ports: ports }
			}
		}

		function inspections() {
			return [
				inspectedContainer('gateway-id', 'mongo-gateway', 'bridge', {
					'28021/tcp': [{ HostIp: '127.0.0.1', HostPort: '28021' }],
					'28022/tcp': [{ HostIp: '127.0.0.1', HostPort: '28022' }],
					'28023/tcp': [{ HostIp: '127.0.0.1', HostPort: '28023' }]
				}),
				...containers.mongoMembers.map((id, index) =>
					inspectedContainer(id, `mongo${index + 1}`, 'container:gateway-id')
				),
				inspectedContainer('mssql-id', 'mssql', 'bridge', {
					'1433/tcp': [{ HostIp: '127.0.0.1', HostPort: '24331' }]
				}),
				inspectedContainer('redis-id', 'redis', 'bridge', {
					'6379/tcp': [{ HostIp: '127.0.0.1', HostPort: '26379' }]
				})
			]
		}

		function dockerOutput(result: ReturnType<typeof inspections>) {
			return Buffer.from(result.map((container) => JSON.stringify(container)).join('\n'))
		}

		beforeEach(() => {
			jest.spyOn(os, 'platform').mockReturnValue('win32')
			jest.spyOn(childProcess, 'execFileSync').mockImplementation(() => {
				throw new Error('Unexpected Docker invocation')
			})
		})

		afterEach(() => jest.restoreAllMocks())

		it('pins inspection to the local Windows pipe despite remote Docker environment overrides', async () => {
			const { validateDockerTestTargets } = await import('./test-environment')
			jest.replaceProperty(process, 'env', {
				...process.env,
				DOCKER_HOST: 'tcp://192.0.2.1:2375',
				DOCKER_CONTEXT: 'remote-test',
				DOCKER_TLS: '1',
				DOCKER_TLS_VERIFY: '1',
				DOCKER_CERT_PATH: 'unused-test-path',
				docker_context: 'another-remote-test',
				Docker_Host: 'tcp://192.0.2.2:2375',
				FG_GUARD_TEST: 'preserved'
			})
			const inspect = jest.spyOn(childProcess, 'execFileSync').mockReturnValue(dockerOutput(inspections()))

			expect(() => validateDockerTestTargets(validTargets(), containers)).not.toThrow()
			expect(inspect).toHaveBeenCalledTimes(1)
			expect(inspect.mock.calls[0][1]?.slice(0, 3)).toEqual(['--host', 'npipe:////./pipe/docker_engine', 'inspect'])
			const options = inspect.mock.calls[0][2] as { env: NodeJS.ProcessEnv }
			for (const key of [
				'DOCKER_HOST',
				'DOCKER_CONTEXT',
				'DOCKER_TLS',
				'DOCKER_TLS_VERIFY',
				'DOCKER_CERT_PATH',
				'docker_context',
				'Docker_Host'
			])
				expect(options.env?.[key]).toBeUndefined()
			expect(options.env?.FG_GUARD_TEST).toBe('preserved')
			expect(process.env.DOCKER_CONTEXT).toBe('remote-test')
		})

		it('rejects platforms without an established local Docker transport before invoking Docker', async () => {
			const { validateDockerTestTargets } = await import('./test-environment')
			jest.spyOn(os, 'platform').mockReturnValue('linux')
			const inspect = jest.spyOn(childProcess, 'execFileSync').mockReturnValue(dockerOutput(inspections()))

			expect(() => validateDockerTestTargets(validTargets(), containers)).toThrow(
				'Docker test inspection requires the local Windows named pipe'
			)
			expect(inspect).not.toHaveBeenCalled()
		})

		it('fails closed without exposing subprocess diagnostics when local inspection fails', async () => {
			const { validateDockerTestTargets } = await import('./test-environment')
			const inspect = jest.spyOn(childProcess, 'execFileSync').mockImplementation(() => {
				throw new Error('Synthetic private subprocess diagnostic')
			})

			expect(() => validateDockerTestTargets(validTargets(), containers)).toThrow(
				/^Unable to inspect test containers through the local Docker named pipe$/
			)
			expect(inspect).toHaveBeenCalledTimes(1)
			const options = inspect.mock.calls[0][2] as { stdio: string[] }
			expect(options.stdio).toEqual(['ignore', 'pipe', 'pipe'])
		})

		it('accepts test-project containers with matching loopback port bindings', async () => {
			jest.spyOn(childProcess, 'execFileSync').mockReturnValue(dockerOutput(inspections()))
			const { validateDockerTestTargets } = await import('./test-environment')
			expect(() => validateDockerTestTargets(validTargets(), containers)).not.toThrow()
		})

		it('rejects a localhost port mapped to an unrelated container project', async () => {
			const result = inspections()
			result[4].Config.Labels['com.docker.compose.project'] = 'another-project'
			jest.spyOn(childProcess, 'execFileSync').mockReturnValue(dockerOutput(result))
			const { validateDockerTestTargets } = await import('./test-environment')
			expect(() => validateDockerTestTargets(validTargets(), containers)).toThrow(
				'Docker container does not belong to the test project'
			)
		})

		it('rejects a replica node outside the verified gateway network', async () => {
			const result = inspections()
			result[2].HostConfig.NetworkMode = 'bridge'
			jest.spyOn(childProcess, 'execFileSync').mockReturnValue(dockerOutput(result))
			const { validateDockerTestTargets } = await import('./test-environment')
			expect(() => validateDockerTestTargets(validTargets(), containers)).toThrow(
				'MongoDB member does not share the gateway network'
			)
		})

		it('rejects a test port exposed beyond loopback', async () => {
			const result = inspections()
			result[4].NetworkSettings.Ports['1433/tcp'].push({ HostIp: '0.0.0.0', HostPort: '24331' })
			jest.spyOn(childProcess, 'execFileSync').mockReturnValue(dockerOutput(result))
			const { validateDockerTestTargets } = await import('./test-environment')
			expect(() => validateDockerTestTargets(validTargets(), containers)).toThrow(
				'Docker test ports must only bind to loopback'
			)
		})

		it('rejects a missing SQL port binding', async () => {
			const result = inspections()
			result[4].NetworkSettings.Ports['1433/tcp'][0].HostPort = '24332'
			jest.spyOn(childProcess, 'execFileSync').mockReturnValue(dockerOutput(result))
			const { validateDockerTestTargets } = await import('./test-environment')
			expect(() => validateDockerTestTargets(validTargets(), containers)).toThrow(
				'Docker container does not expose the expected test port'
			)
		})

		it('rejects a stopped test container', async () => {
			const result = inspections()
			result[5].State.Running = false
			jest.spyOn(childProcess, 'execFileSync').mockReturnValue(dockerOutput(result))
			const { validateDockerTestTargets } = await import('./test-environment')
			expect(() => validateDockerTestTargets(validTargets(), containers)).toThrow(
				'Docker test container is not running'
			)
		})

		it('rejects unsafe targets before inspecting Docker', async () => {
			const inspect = jest.spyOn(childProcess, 'execFileSync')
			const { validateDockerTestTargets } = await import('./test-environment')
			const targets = validTargets()
			targets.sqlConnections[0].host = '192.0.2.1'
			expect(() => validateDockerTestTargets(targets, containers)).toThrow('must use a loopback IP address')
			expect(inspect).not.toHaveBeenCalled()
		})
	})
})

describe('host-to-runner guard attestation', () => {
	const gatewayId = 'a'.repeat(64)
	const runnerId = 'b'.repeat(64)
	const sqlContainerId = 'c'.repeat(64)
	const hostname = gatewayId.slice(0, 12)
	const issuedAt = '2026-12-09T08:00:00.000Z'
	const now = Date.parse(issuedAt) + 1000
	const hostKey = generateKeyPairSync('ed25519')
	const otherKey = generateKeyPairSync('ed25519')
	const publicKey = hostKey.publicKey.export({ type: 'spki', format: 'pem' }).toString()
	const namespace = ['hostname', 'hosts', 'resolv.conf']
		.map((file, index) => `${index} 1 0:1 /docker/containers/${gatewayId}/${file} /etc/${file} rw - ext4 /dev/sda rw`)
		.join('\n')
	const guardMount = '20 1 0:86 /guard /run/finished-goods-guard ro,noatime - 9p E:\\134 rw'
	const mountinfo = `${namespace}\n${guardMount}`
	const attestationPath = '/run/finished-goods-guard/attestation.json'
	const publicKeyPath = '/run/finished-goods-guard/attestation-ed25519.pub.pem'
	const fields = ['version', 'project', 'gatewayId', 'runnerId', 'hostname', 'issuedAt', 'expiresAt'] as const

	function attestation(overrides: Record<string, unknown> = {}, key: KeyObject = hostKey.privateKey) {
		const body: Record<string, unknown> = {
			version: 2,
			project: 'finished-goods-test-123',
			gatewayId,
			runnerId,
			hostname,
			issuedAt,
			expiresAt: '2026-12-09T08:15:00.000Z',
			...overrides
		}
		const payload = JSON.stringify(['finished-goods-guard-attestation-v2', ...fields.map((field) => body[field])])
		return { ...body, signature: sign(null, Buffer.from(payload), key).toString('base64') }
	}

	function runnerInput(overrides: Record<string, unknown> = {}) {
		return { text: JSON.stringify(attestation()), publicKey, mountinfo, hostname, now, ...overrides }
	}

	afterEach(() => jest.restoreAllMocks())

	it('accepts fresh signed host evidence bound to the runner gateway namespace and hostname', async () => {
		const { verifyRunnerGuardAttestation } = await import('./test-environment')
		expect(verifyRunnerGuardAttestation(runnerInput())).toMatchObject({ gatewayId, hostname })
	})

	it.each([
		['expired evidence', runnerInput({ now: Date.parse(issuedAt) + 16 * 60_000 })],
		[
			'evidence changed after signing',
			runnerInput({ text: JSON.stringify({ ...attestation(), runnerId: 'd'.repeat(64) }) })
		],
		['evidence signed by another key', runnerInput({ text: JSON.stringify(attestation({}, otherKey.privateKey)) })],
		[
			'evidence verified against another public key',
			runnerInput({ publicKey: otherKey.publicKey.export({ type: 'spki', format: 'pem' }).toString() })
		],
		[
			'a forged signature',
			runnerInput({ text: JSON.stringify({ ...attestation(), signature: Buffer.alloc(64).toString('base64') }) })
		],
		[
			'unsigned legacy evidence with a digest',
			runnerInput({
				text: JSON.stringify({
					...attestation({ version: 1 }),
					signature: undefined,
					digest: createHash('sha256').update('x').digest('hex')
				})
			})
		],
		[
			'a non-Ed25519 public key',
			runnerInput({
				publicKey: generateKeyPairSync('ec', { namedCurve: 'P-256' })
					.publicKey.export({ type: 'spki', format: 'pem' })
					.toString()
			})
		],
		[
			'a self-asserted SQL container claim the runner cannot observe',
			runnerInput({ text: JSON.stringify(attestation({ sqlContainerId })) })
		],
		['another gateway namespace', runnerInput({ mountinfo: mountinfo.replaceAll(gatewayId, 'e'.repeat(64)) })],
		[
			'a mixed namespace',
			runnerInput({
				mountinfo: `${mountinfo}\n9 1 0:1 /docker/containers/${'e'.repeat(64)}/hosts /x rw - ext4 /dev/sda rw`
			})
		],
		['another hostname', runnerInput({ hostname: 'other-host' })],
		[
			'a TTL above the limit',
			runnerInput({ text: JSON.stringify(attestation({ expiresAt: '2026-12-09T09:00:00.000Z' })) })
		],
		['unknown fields', runnerInput({ text: JSON.stringify({ ...attestation(), extra: true }) })]
	])('rejects %s', async (_case, input) => {
		const { verifyRunnerGuardAttestation } = await import('./test-environment')
		expect(() => verifyRunnerGuardAttestation(input)).toThrow()
	})

	describe('runner evidence files', () => {
		const files = [
			{ path: attestationPath, ownerUid: 0, isFile: true, writable: false },
			{ path: publicKeyPath, ownerUid: 0, isFile: true, writable: false }
		]

		it('accepts root-owned evidence on a read-only mount for a non-root runner', async () => {
			const { verifyRunnerGuardFiles } = await import('./test-environment')
			expect(() => verifyRunnerGuardFiles({ uid: 1000, mountinfo, files })).not.toThrow()
		})

		it.each([
			['a root runner', { uid: 0 }, 'Test runner must not run as root'],
			[
				'a writable attestation file',
				{ files: [{ ...files[0], writable: true }, files[1]] },
				'Host guard evidence must not be writable by the runner'
			],
			[
				'a writable public key',
				{ files: [files[0], { ...files[1], writable: true }] },
				'Host guard evidence must not be writable by the runner'
			],
			[
				'evidence owned by the runner user',
				{ files: [{ ...files[0], ownerUid: 1000 }, files[1]] },
				'Host guard evidence must not be owned by the runner user'
			],
			[
				'a symlink or oversized file',
				{ files: [{ ...files[0], isFile: false }, files[1]] },
				'Host guard evidence must be a regular file'
			],
			[
				'a read-write guard mount',
				{ mountinfo: mountinfo.replace('ro,noatime', 'rw,noatime') },
				'Host guard evidence must be mounted read-only'
			],
			[
				'a read-write file mounted over the read-only directory',
				{ mountinfo: `${mountinfo}\n21 20 0:87 /a ${attestationPath} rw,noatime - ext4 /dev/sdb rw` },
				'Host guard evidence must be mounted read-only'
			],
			['a missing guard mount', { mountinfo: namespace }, 'Host guard evidence must be mounted read-only'],
			['a missing public key', { files: [files[0]] }, 'Host guard evidence is incomplete']
		])('rejects %s', async (_case, overrides, message) => {
			const { verifyRunnerGuardFiles } = await import('./test-environment')
			expect(() => verifyRunnerGuardFiles({ uid: 1000, mountinfo, files, ...overrides })).toThrow(message)
		})
	})

	describe('runner write target', () => {
		function isolatedRunner(options: { uid: number; writable: boolean }) {
			jest.spyOn(os, 'platform').mockReturnValue('linux')
			jest.spyOn(os, 'hostname').mockReturnValue(hostname)
			jest.spyOn(os, 'networkInterfaces').mockReturnValue({
				lo: [{ address: '127.0.0.1', internal: true }]
			} as never)
			jest.spyOn(fs, 'existsSync').mockReturnValue(true)
			jest.spyOn(process, 'getuid').mockReturnValue(options.uid)
			jest.spyOn(fs, 'lstatSync').mockReturnValue({
				uid: 0,
				size: 100,
				isFile: () => true,
				isSymbolicLink: () => false
			} as never)
			jest.spyOn(fs, 'accessSync').mockImplementation(() => {
				if (!options.writable) throw Object.assign(new Error('EROFS'), { code: 'EROFS' })
			})
			jest.spyOn(Date, 'now').mockReturnValue(now)
			const contents: Record<string, string> = {
				'/proc/net/route': 'Iface Destination Gateway Flags\n',
				'/proc/self/mountinfo': mountinfo,
				[attestationPath]: JSON.stringify(attestation()),
				[publicKeyPath]: publicKey
			}
			return jest.spyOn(fs, 'readFileSync').mockImplementation((file: fs.PathOrFileDescriptor) => {
				const content = contents[String(file)]
				if (content === undefined) throw new Error('Unexpected file read')
				return content
			})
		}

		it('fails closed outside the isolated runner before reading evidence', async () => {
			const { assertRunnerWriteTarget } = await import('./test-environment')
			jest.spyOn(os, 'platform').mockReturnValue('win32')
			expect(() => assertRunnerWriteTarget()).toThrow('Test runner must be inside a Linux container')
		})

		it('accepts signed evidence from a read-only mount in a non-root runner', async () => {
			const { assertRunnerWriteTarget } = await import('./test-environment')
			isolatedRunner({ uid: 1000, writable: false })
			expect(assertRunnerWriteTarget()).toMatchObject({ gatewayId, runnerId, hostname })
		})

		it('rejects a root runner before reading evidence', async () => {
			const { assertRunnerWriteTarget } = await import('./test-environment')
			const read = isolatedRunner({ uid: 0, writable: false })
			expect(() => assertRunnerWriteTarget()).toThrow('Test runner must not run as root')
			expect(read.mock.calls.map(([file]) => String(file))).toEqual(['/proc/net/route'])
		})

		it('rejects evidence the runner process can write', async () => {
			const { assertRunnerWriteTarget } = await import('./test-environment')
			isolatedRunner({ uid: 1000, writable: true })
			expect(() => assertRunnerWriteTarget()).toThrow('Host guard evidence must not be writable by the runner')
		})
	})

	describe('host signing', () => {
		const containers = {
			project: 'finished-goods-test-123',
			gateway: 'gateway',
			mongoMembers: ['m1', 'm2', 'm3'],
			mssql: 'mssql',
			redis: 'redis',
			runner: 'runner'
		}
		const env = {
			LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local'
		}

		it('signs evidence only when two host inspections agree around the identity read', async () => {
			const { issueHostGuardAttestation, verifyRunnerGuardAttestation } = await import('./test-environment')
			jest.spyOn(os, 'platform').mockReturnValue('win32')
			const validate = jest.mocked(validateIsolatedNetwork)
			validate.mockReturnValue({ sqlContainerId, sqlHostname: hostname })
			const inspect = jest
				.spyOn(childProcess, 'execFileSync')
				.mockReturnValue(Buffer.from(`${gatewayId}\n${runnerId}\n`))
			const issued = await issueHostGuardAttestation(containers, new Date(issuedAt), hostKey.privateKey)
			expect(validate).toHaveBeenCalledTimes(2)
			expect(inspect.mock.calls[0][1]?.slice(0, 2)).toEqual(['--host', 'npipe:////./pipe/docker_engine'])
			expect(issued).not.toHaveProperty('sqlContainerId')
			expect(issued).not.toHaveProperty('digest')
			expect(verifyRunnerGuardAttestation(runnerInput({ text: JSON.stringify(issued) }))).toEqual(issued)
			expect(() =>
				verifyRunnerGuardAttestation(
					runnerInput({
						text: JSON.stringify(issued),
						publicKey: otherKey.publicKey.export({ type: 'spki', format: 'pem' }).toString()
					})
				)
			).toThrow('Invalid host guard attestation signature')

			validate.mockReset()
			validate
				.mockReturnValueOnce({ sqlContainerId, sqlHostname: hostname })
				.mockReturnValueOnce({ sqlContainerId: 'd'.repeat(64), sqlHostname: hostname })
			await expect(issueHostGuardAttestation(containers, new Date(issuedAt), hostKey.privateKey)).rejects.toThrow(
				'Docker test identity changed during attestation'
			)
		})

		it('keeps the private key directory outside the repository and outside the runner mount', async () => {
			const { hostGuardDirectories } = await import('./test-environment')
			expect(hostGuardDirectories(env)).toEqual({
				keys: 'C:\\Users\\tester\\AppData\\Local\\finished-goods-test\\keys',
				publish: 'C:\\Users\\tester\\AppData\\Local\\finished-goods-test\\runner-guard'
			})
			expect(() =>
				hostGuardDirectories({
					...env,
					FINISHED_GOODS_TEST_GUARD_KEY_DIR:
						'C:\\Users\\tester\\AppData\\Local\\finished-goods-test\\runner-guard\\keys'
				})
			).toThrow('Host guard private key must not be inside the runner mount')
			expect(() =>
				hostGuardDirectories({
					...env,
					FINISHED_GOODS_TEST_GUARD_DIR: 'C:\\Users\\tester\\AppData\\Local\\finished-goods-test'
				})
			).toThrow('Host guard private key must not be inside the runner mount')
			expect(() => hostGuardDirectories({ ...env, FINISHED_GOODS_TEST_GUARD_KEY_DIR: 'keys' })).toThrow(
				'Host guard directories must be absolute paths'
			)
			expect(() => hostGuardDirectories({})).toThrow('Host guard directories must be absolute paths')
		})

		it('creates the key once, restricts it to the current user and publishes only the public key', async () => {
			const { ensureHostGuardKey } = await import('./test-environment')
			jest.spyOn(os, 'platform').mockReturnValue('win32')
			jest.spyOn(os, 'userInfo').mockReturnValue({ username: 'tester' } as never)
			jest.spyOn(fs, 'mkdirSync').mockReturnValue(undefined)
			jest.spyOn(fs, 'existsSync').mockReturnValue(false)
			jest.spyOn(fs, 'renameSync').mockReturnValue(undefined)
			const write = jest.spyOn(fs, 'writeFileSync').mockReturnValue(undefined)
			const icacls = jest.spyOn(childProcess, 'execFileSync').mockReturnValue(Buffer.from(''))

			const key = ensureHostGuardKey(env)

			expect(key.asymmetricKeyType).toBe('ed25519')
			expect(icacls).toHaveBeenCalledWith(
				'icacls',
				[
					'C:\\Users\\tester\\AppData\\Local\\finished-goods-test\\keys',
					'/inheritance:r',
					'/grant:r',
					'tester:(OI)(CI)F'
				],
				expect.anything()
			)
			const writes = write.mock.calls.map(([file, content, options]) => ({
				file: String(file),
				content: String(content),
				options
			}))
			const privateWrite = writes.find(({ content }) => content.includes('PRIVATE KEY'))
			expect(privateWrite).toMatchObject({
				file: 'C:\\Users\\tester\\AppData\\Local\\finished-goods-test\\keys\\attestation-ed25519.pem',
				options: { flag: 'wx', mode: 0o600 }
			})
			const published = writes.filter(({ file }) => file.includes('runner-guard'))
			expect(published).toHaveLength(1)
			expect(published[0].content).toContain('PUBLIC KEY')
			expect(published[0].content).not.toContain('PRIVATE KEY')
		})

		it('fails closed when the key directory cannot be restricted, before creating a key', async () => {
			const { ensureHostGuardKey } = await import('./test-environment')
			jest.spyOn(os, 'platform').mockReturnValue('win32')
			jest.spyOn(os, 'userInfo').mockReturnValue({ username: 'tester' } as never)
			jest.spyOn(fs, 'mkdirSync').mockReturnValue(undefined)
			const write = jest.spyOn(fs, 'writeFileSync').mockReturnValue(undefined)
			jest.spyOn(childProcess, 'execFileSync').mockImplementation(() => {
				throw new Error('denied')
			})
			expect(() => ensureHostGuardKey(env)).toThrow(
				'Unable to restrict the host guard key directory to the current user'
			)
			expect(write).not.toHaveBeenCalled()
		})

		it('publishes evidence to the read-only mount source without writing through Docker', async () => {
			const { installHostGuardAttestation } = await import('./test-environment')
			jest.spyOn(os, 'platform').mockReturnValue('win32')
			const docker = jest.spyOn(childProcess, 'execFileSync')
			jest.spyOn(fs, 'readFileSync').mockReturnValue(publicKey)
			jest.spyOn(fs, 'renameSync').mockReturnValue(undefined)
			const write = jest.spyOn(fs, 'writeFileSync').mockReturnValue(undefined)
			const valid = attestation() as Parameters<typeof installHostGuardAttestation>[0]

			installHostGuardAttestation(valid, env)
			expect(write).toHaveBeenCalledTimes(1)
			expect(String(write.mock.calls[0][0])).toMatch(
				/^C:\\Users\\tester\\AppData\\Local\\finished-goods-test\\runner-guard\\attestation\.json\./
			)
			expect(docker).not.toHaveBeenCalled()

			write.mockClear()
			expect(() => installHostGuardAttestation(attestation({}, otherKey.privateKey) as typeof valid, env)).toThrow(
				'Invalid host guard attestation signature'
			)
			expect(write).not.toHaveBeenCalled()
		})
	})
})
