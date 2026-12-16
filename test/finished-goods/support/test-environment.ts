import { mongo } from 'mongoose'
import childProcess from 'node:child_process'
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { IsolatedContainers } from './isolated-network'
import { assertIsolatedRuntime } from './isolated-runtime'

export const RUNNER_GUARD_DIRECTORY = '/run/finished-goods-guard'
export const RUNNER_GUARD_ATTESTATION_PATH = `${RUNNER_GUARD_DIRECTORY}/attestation.json`
export const RUNNER_GUARD_PUBLIC_KEY_PATH = `${RUNNER_GUARD_DIRECTORY}/attestation-ed25519.pub.pem`
const ATTESTATION_FILE = 'attestation.json'
const PUBLIC_KEY_FILE = 'attestation-ed25519.pub.pem'
const PRIVATE_KEY_FILE = 'attestation-ed25519.pem'
const SIGNATURE_CONTEXT = 'finished-goods-guard-attestation-v2'
const ATTESTATION_FIELDS = ['version', 'project', 'gatewayId', 'runnerId', 'hostname', 'issuedAt', 'expiresAt'] as const
const ATTESTATION_TTL_MS = 15 * 60 * 1000
const ATTESTATION_CLOCK_SKEW_MS = 60 * 1000
const DOCKER_ID = /^[a-f0-9]{64}$/
const REPOSITORY_ROOT = path.resolve(__dirname, '..', '..', '..')

// Evidence produced by the host Docker guard and re-verified inside the runner before every write.
// It is signed with an Ed25519 key that only exists on the host (never mounted into a container);
// the runner holds only the public key. Attestation and public key reach the runner through a
// read-only bind mount, and the runner refuses to verify while it runs as root or while it could
// write either file. The runner still binds the evidence to what it observes on every write: the
// gateway network namespace from /proc/self/mountinfo, the runner hostname, the SQL
// SERVERPROPERTY('MachineName') and the Mongo hostInfo hostname must all equal the gateway hostname.
export type HostGuardAttestation = {
	version: 2
	project: string
	gatewayId: string
	runnerId: string
	hostname: string
	issuedAt: string
	expiresAt: string
	signature: string
}

type AttestationBody = Omit<HostGuardAttestation, 'signature'>
export type HostGuardEnvironment = Readonly<Record<string, string | undefined>>

function signedPayload(attestation: AttestationBody): Buffer {
	return Buffer.from(
		JSON.stringify([SIGNATURE_CONTEXT, ...ATTESTATION_FIELDS.map((field) => attestation[field])]),
		'utf8'
	)
}

function assertEd25519(key: KeyObject, type: 'public' | 'private'): void {
	if (key.type !== type || key.asymmetricKeyType !== 'ed25519') throw new Error(`Invalid host guard ${type} key`)
}

function parsePublicKey(pem: string): KeyObject {
	let key: KeyObject
	try {
		key = createPublicKey({ key: pem, format: 'pem' })
	} catch {
		throw new Error('Invalid host guard public key')
	}
	assertEd25519(key, 'public')
	return key
}

function validateAttestation(value: unknown, publicKey: KeyObject): HostGuardAttestation {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid host guard attestation')
	const record = value as Record<string, unknown>
	const fields = [...ATTESTATION_FIELDS, 'signature']
	if (Object.keys(record).length !== fields.length || fields.some((field) => !Object.hasOwn(record, field)))
		throw new Error('Invalid host guard attestation')
	const attestation = record as HostGuardAttestation
	const issued = Date.parse(attestation.issuedAt)
	const expires = Date.parse(attestation.expiresAt)
	if (
		attestation.version !== 2 ||
		typeof attestation.project !== 'string' ||
		!/^finished-goods-test-[a-z0-9][a-z0-9-]*$/.test(attestation.project) ||
		[attestation.gatewayId, attestation.runnerId].some((id) => typeof id !== 'string' || !DOCKER_ID.test(id)) ||
		attestation.gatewayId === attestation.runnerId ||
		attestation.hostname !== attestation.gatewayId.slice(0, 12) ||
		typeof attestation.issuedAt !== 'string' ||
		typeof attestation.expiresAt !== 'string' ||
		new Date(issued).toISOString() !== attestation.issuedAt ||
		new Date(expires).toISOString() !== attestation.expiresAt ||
		expires <= issued ||
		expires - issued > ATTESTATION_TTL_MS ||
		typeof attestation.signature !== 'string' ||
		!/^[A-Za-z0-9+/]{86}==$/.test(attestation.signature)
	)
		throw new Error('Invalid host guard attestation')
	assertEd25519(publicKey, 'public')
	if (!verify(null, signedPayload(attestation), publicKey, Buffer.from(attestation.signature, 'base64')))
		throw new Error('Invalid host guard attestation signature')
	return attestation
}

function dockerEnvironment(): NodeJS.ProcessEnv {
	const env = { ...process.env }
	const dockerOverrides = ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']
	for (const key of Object.keys(env)) if (dockerOverrides.includes(key.toUpperCase())) delete env[key]
	return env
}

function isInside(child: string, parent: string): boolean {
	const relative = path.win32.relative(parent.toLowerCase(), child.toLowerCase())
	return relative === '' || (!relative.startsWith('..') && !path.win32.isAbsolute(relative))
}

/**
 * Host directories: the private key directory (never mounted) and the directory bind-mounted
 * read-only into the runner at RUNNER_GUARD_DIRECTORY. Both must be outside the repository and
 * must not contain each other. Defaults live under %LOCALAPPDATA%\finished-goods-test.
 */
export function hostGuardDirectories(env: HostGuardEnvironment = process.env): { keys: string; publish: string } {
	const base = env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, 'finished-goods-test') : undefined
	const keys = env.FINISHED_GOODS_TEST_GUARD_KEY_DIR || (base && path.win32.join(base, 'keys'))
	const publish = env.FINISHED_GOODS_TEST_GUARD_DIR || (base && path.win32.join(base, 'runner-guard'))
	if (!keys || !publish || !path.win32.isAbsolute(keys) || !path.win32.isAbsolute(publish))
		throw new Error('Host guard directories must be absolute paths')
	const resolved = { keys: path.win32.resolve(keys), publish: path.win32.resolve(publish) }
	if (isInside(resolved.keys, resolved.publish) || isInside(resolved.publish, resolved.keys))
		throw new Error('Host guard private key must not be inside the runner mount')
	if (isInside(resolved.keys, REPOSITORY_ROOT) || isInside(resolved.publish, REPOSITORY_ROOT))
		throw new Error('Host guard directories must be outside the repository')
	return resolved
}

function assertWindowsHost(): void {
	if (os.platform() !== 'win32') throw new Error('Host guard attestation requires the local Windows named pipe')
}

function writeFileAtomically(file: string, content: string): void {
	const temporary = `${file}.${process.pid}.tmp`
	fs.writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx' })
	fs.renameSync(temporary, file)
}

/**
 * Loads (or creates once) the host Ed25519 signing key, restricts the key directory to the current
 * Windows user and publishes only the public key to the runner mount. The key is never logged.
 */
export function ensureHostGuardKey(env: HostGuardEnvironment = process.env): KeyObject {
	assertWindowsHost()
	const { keys, publish } = hostGuardDirectories(env)
	fs.mkdirSync(keys, { recursive: true })
	fs.mkdirSync(publish, { recursive: true })
	try {
		childProcess.execFileSync('icacls', [keys, '/inheritance:r', '/grant:r', `${os.userInfo().username}:(OI)(CI)F`], {
			windowsHide: true,
			stdio: ['ignore', 'ignore', 'ignore']
		})
	} catch {
		throw new Error('Unable to restrict the host guard key directory to the current user')
	}
	const keyFile = path.win32.join(keys, PRIVATE_KEY_FILE)
	let privateKey: KeyObject
	if (fs.existsSync(keyFile)) {
		try {
			privateKey = createPrivateKey({ key: fs.readFileSync(keyFile, 'utf8'), format: 'pem' })
		} catch {
			throw new Error('Invalid host guard private key')
		}
	} else {
		privateKey = generateKeyPairSync('ed25519').privateKey
		fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 })
	}
	assertEd25519(privateKey, 'private')
	const publicPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString()
	const publicFile = path.win32.join(publish, PUBLIC_KEY_FILE)
	if (!fs.existsSync(publicFile) || fs.readFileSync(publicFile, 'utf8') !== publicPem)
		writeFileAtomically(publicFile, publicPem)
	return privateKey
}

// Host side: inspect twice around the identity read so a container swap between reads is rejected.
export async function issueHostGuardAttestation(
	containers: IsolatedContainers,
	now: Date = new Date(),
	signingKey: KeyObject = ensureHostGuardKey()
): Promise<HostGuardAttestation> {
	assertWindowsHost()
	assertEd25519(signingKey, 'private')
	const { validateIsolatedNetwork } = await import('./isolated-network')
	const first = validateIsolatedNetwork(containers)
	let ids: string[]
	try {
		ids = childProcess
			.execFileSync(
				'docker',
				[
					'--host',
					'npipe:////./pipe/docker_engine',
					'inspect',
					'--format',
					'{{.Id}}',
					containers.gateway,
					containers.runner
				],
				{ windowsHide: true, env: dockerEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] }
			)
			.toString()
			.trim()
			.split(/\r?\n/)
	} catch {
		throw new Error('Unable to inspect isolated test containers through the local Docker named pipe')
	}
	const second = validateIsolatedNetwork(containers)
	if (first.sqlContainerId !== second.sqlContainerId || first.sqlHostname !== second.sqlHostname)
		throw new Error('Docker test identity changed during attestation')
	if (ids.length !== 2 || ids.some((id) => !DOCKER_ID.test(id))) throw new Error('Invalid Docker container identity')
	const [gatewayId, runnerId] = ids
	const body: AttestationBody = {
		version: 2,
		project: containers.project,
		gatewayId,
		runnerId,
		hostname: first.sqlHostname,
		issuedAt: now.toISOString(),
		expiresAt: new Date(now.getTime() + ATTESTATION_TTL_MS).toISOString()
	}
	const signature = sign(null, signedPayload(body), signingKey).toString('base64')
	return validateAttestation({ ...body, signature }, createPublicKey(signingKey))
}

// Host side: publishes into the directory the runner mounts read-only; nothing is written through Docker.
export function installHostGuardAttestation(
	attestation: HostGuardAttestation,
	env: HostGuardEnvironment = process.env
): void {
	assertWindowsHost()
	const { publish } = hostGuardDirectories(env)
	let publicKey: KeyObject
	try {
		publicKey = parsePublicKey(fs.readFileSync(path.win32.join(publish, PUBLIC_KEY_FILE), 'utf8'))
	} catch {
		throw new Error('Host guard public key is not published')
	}
	const verified = validateAttestation(attestation, publicKey)
	try {
		writeFileAtomically(path.win32.join(publish, ATTESTATION_FILE), JSON.stringify(verified))
	} catch {
		throw new Error('Unable to publish the host guard attestation')
	}
}

// Runner side: binds the attestation to this runner's network namespace through the gateway
// container files Docker bind-mounts for shared-namespace containers.
export function verifyRunnerGuardAttestation(input: {
	text: string
	publicKey: string
	mountinfo: string
	hostname: string
	now: number
}): HostGuardAttestation {
	if (typeof input.text !== 'string' || input.text.length > 4096) throw new Error('Invalid host guard attestation')
	if (typeof input.publicKey !== 'string' || input.publicKey.length > 4096)
		throw new Error('Invalid host guard public key')
	let parsed: unknown
	try {
		parsed = JSON.parse(input.text) as unknown
	} catch {
		throw new Error('Invalid host guard attestation')
	}
	const attestation = validateAttestation(parsed, parsePublicKey(input.publicKey))
	if (
		!Number.isFinite(input.now) ||
		Date.parse(attestation.issuedAt) > input.now + ATTESTATION_CLOCK_SKEW_MS ||
		input.now >= Date.parse(attestation.expiresAt)
	)
		throw new Error('Host guard attestation is expired')
	const owners = new Map<string, Set<string>>()
	for (const match of input.mountinfo.matchAll(/\/containers\/([a-f0-9]{64})\/(hostname|hosts|resolv\.conf)(?=\s)/g)) {
		const files = owners.get(match[1]) ?? new Set<string>()
		files.add(match[2])
		owners.set(match[1], files)
	}
	if (owners.size !== 1 || owners.get(attestation.gatewayId)?.size !== 3)
		throw new Error('Runner is not in the attested gateway network namespace')
	if (input.hostname !== attestation.hostname)
		throw new Error('Runner hostname does not match the host guard attestation')
	return attestation
}

export type RunnerGuardFile = { path: string; ownerUid: number; isFile: boolean; writable: boolean }

/**
 * Runner side: the evidence must come from a read-only mount the runner process cannot change.
 * Rejects a root runner, a writable or read-write-mounted guard directory, files owned by the
 * runner user (it could chmod them) and anything that is not a regular file.
 */
export function verifyRunnerGuardFiles(input: { uid: number; mountinfo: string; files: RunnerGuardFile[] }): void {
	if (!Number.isInteger(input.uid) || input.uid === 0) throw new Error('Test runner must not run as root')
	const mounts = input.mountinfo
		.split(/\r?\n/)
		.map((line) => line.split(' '))
		.filter((fields) => fields[4] === RUNNER_GUARD_DIRECTORY || fields[4]?.startsWith(`${RUNNER_GUARD_DIRECTORY}/`))
	if (
		!mounts.some((fields) => fields[4] === RUNNER_GUARD_DIRECTORY) ||
		mounts.some((fields) => !fields[5]?.split(',').includes('ro'))
	)
		throw new Error('Host guard evidence must be mounted read-only')
	const expected = [RUNNER_GUARD_ATTESTATION_PATH, RUNNER_GUARD_PUBLIC_KEY_PATH]
	if (
		input.files.length !== expected.length ||
		expected.some((file) => !input.files.some((entry) => entry.path === file))
	)
		throw new Error('Host guard evidence is incomplete')
	for (const file of input.files) {
		if (!file.isFile) throw new Error('Host guard evidence must be a regular file')
		if (file.writable) throw new Error('Host guard evidence must not be writable by the runner')
		if (file.ownerUid === input.uid) throw new Error('Host guard evidence must not be owned by the runner user')
	}
}

function inspectRunnerGuardFile(file: string): RunnerGuardFile {
	const info = fs.lstatSync(file)
	let writable = true
	try {
		fs.accessSync(file, fs.constants.W_OK)
	} catch {
		writable = false
	}
	return {
		path: file,
		ownerUid: info.uid,
		isFile: info.isFile() && !info.isSymbolicLink() && info.size <= 4096,
		writable
	}
}

export function assertRunnerWriteTarget(): HostGuardAttestation {
	assertIsolatedRuntime()
	const uid = typeof process.getuid === 'function' ? process.getuid() : 0
	if (uid === 0) throw new Error('Test runner must not run as root')
	let text: string
	let publicKey: string
	let mountinfo: string
	let files: RunnerGuardFile[]
	try {
		mountinfo = fs.readFileSync('/proc/self/mountinfo', 'utf8')
		files = [RUNNER_GUARD_ATTESTATION_PATH, RUNNER_GUARD_PUBLIC_KEY_PATH].map(inspectRunnerGuardFile)
		text = fs.readFileSync(RUNNER_GUARD_ATTESTATION_PATH, 'utf8')
		publicKey = fs.readFileSync(RUNNER_GUARD_PUBLIC_KEY_PATH, 'utf8')
	} catch {
		throw new Error('Host guard attestation is not available in the runner')
	}
	verifyRunnerGuardFiles({ uid, mountinfo, files })
	return verifyRunnerGuardAttestation({ text, publicKey, mountinfo, hostname: os.hostname(), now: Date.now() })
}

type TestEndpoint = {
	host: string
	port: number
}

type TestSqlConnection = TestEndpoint & {
	name: string
	database: string
}

export type TestDatabaseTargets = {
	mongoUri: string
	mongoDatabase: string
	sqlConnections: TestSqlConnection[]
	redis: TestEndpoint & { keyPrefix: string }
}

export type TestDockerContainers = {
	project: string
	gateway: string
	mongoMembers: string[]
	mssql: string
	redis: string
}

const REQUIRED_SQL_DATABASES: Readonly<Record<string, string>> = {
	DATA_LAKE: 'finished_goods_test',
	SYSCLOUD: 'syscloud_vn_test',
	ERP: 'wuerp_vnrd_test',
	DATA_SOURCE_DATA_LAKE_CENTRAL: 'finished_goods_test'
}
const REQUIRED_SQL_CONNECTIONS = Object.keys(REQUIRED_SQL_DATABASES)

function assertLoopbackEndpoint(endpoint: TestEndpoint, name: string): void {
	if (!['127.0.0.1', '::1'].includes(endpoint.host)) throw new Error(`${name} must use a loopback IP address`)
	if (!Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535)
		throw new Error(`${name} must use a valid TCP port`)
}

function assertTestDatabaseName(name: string, label: string): void {
	if (!/^[A-Za-z][A-Za-z0-9_]{0,58}_test$/.test(name))
		throw new Error(`${label} must be a valid database name ending in _test`)
}

export function validateTestDatabaseTargets(targets: TestDatabaseTargets): void {
	assertTestDatabaseName(targets.mongoDatabase, 'MongoDB database')

	const options = new mongo.MongoClient(targets.mongoUri).options
	if (options.proxyHost) throw new Error('MongoDB proxy is not allowed')
	if (options.srvHost || options.directConnection || !options.replicaSet)
		throw new Error('MongoDB must use an explicit replica set URI')
	if (options.dbName !== targets.mongoDatabase) throw new Error('MongoDB URI and configured database must match')
	if (options.hosts.length !== 3) throw new Error('MongoDB must specify three replica set members')
	for (const { host, port } of options.hosts) {
		if (host === undefined || port === undefined) throw new Error('MongoDB member must have a host and port')
		assertLoopbackEndpoint({ host, port }, 'MongoDB member')
	}
	if (new Set(options.hosts.map(({ host, port }) => `${host}:${port}`)).size !== 3)
		throw new Error('MongoDB replica set members must have distinct endpoints')

	const names = targets.sqlConnections.map((connection) => connection.name)
	if (
		names.length !== REQUIRED_SQL_CONNECTIONS.length ||
		REQUIRED_SQL_CONNECTIONS.some((name) => !names.includes(name))
	)
		throw new Error('All named MSSQL connections must be configured exactly once')
	for (const connection of targets.sqlConnections) {
		assertLoopbackEndpoint(connection, `MSSQL ${connection.name}`)
		assertTestDatabaseName(connection.database, `MSSQL ${connection.name} database`)
		if (connection.database !== REQUIRED_SQL_DATABASES[connection.name])
			throw new Error(`MSSQL ${connection.name} database is not the approved test target`)
	}

	assertLoopbackEndpoint(targets.redis, 'Redis')
	if (!targets.redis.keyPrefix.trim()) throw new Error('Redis test key prefix is required')
}

function objectValue(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Docker inspection result')
	return value as Record<string, unknown>
}

function validateBinding(ports: Record<string, unknown>, containerPort: number, endpoint: TestEndpoint): void {
	const bindings = ports[`${containerPort}/tcp`]
	if (!Array.isArray(bindings)) throw new Error('Docker container does not expose the expected test port')
	const matches = bindings.some((value: unknown) => {
		const binding = objectValue(value)
		return binding.HostIp === endpoint.host && binding.HostPort === String(endpoint.port)
	})
	if (!matches) throw new Error('Docker container does not expose the expected test port')
}

export function validateDockerTestTargets(targets: TestDatabaseTargets, containers: TestDockerContainers): void {
	validateTestDatabaseTargets(targets)
	if (!/^finished-goods-test-[a-z0-9][a-z0-9-]*$/.test(containers.project))
		throw new Error('Invalid Docker test project name')
	if (containers.mongoMembers.length !== 3) throw new Error('Three MongoDB containers are required')

	const ids = [containers.gateway, ...containers.mongoMembers, containers.mssql, containers.redis]
	if (ids.some((id) => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) || new Set(ids).size !== ids.length)
		throw new Error('Docker test container identifiers must be valid and distinct')

	if (os.platform() !== 'win32') throw new Error('Docker test inspection requires the local Windows named pipe')

	// Pin the local transport; loopback bindings reported by a remote daemon are not local evidence.
	// This does not establish pipe-server trust or actual host port ownership.
	const env = { ...process.env }
	const dockerOverrides = ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']
	for (const key of Object.keys(env)) {
		if (dockerOverrides.includes(key.toUpperCase())) delete env[key]
	}
	const format =
		'{"Id":{{json .Id}},"State":{"Running":{{json .State.Running}}},"Config":{"Labels":{{json .Config.Labels}}},"HostConfig":{"NetworkMode":{{json .HostConfig.NetworkMode}}},"NetworkSettings":{"Ports":{{json .NetworkSettings.Ports}}}}'
	let output: Buffer
	try {
		output = childProcess.execFileSync(
			'docker',
			['--host', 'npipe:////./pipe/docker_engine', 'inspect', '--format', format, ...ids],
			{ windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }
		)
	} catch {
		throw new Error('Unable to inspect test containers through the local Docker named pipe')
	}
	const lines = output.toString().trim().split(/\r?\n/)
	if (lines.length !== ids.length) throw new Error('Docker inspection did not return every test container')

	const expectedServices = ['mongo-gateway', 'mongo1', 'mongo2', 'mongo3', 'mssql', 'redis']
	const inspected = lines.map((line, index) => {
		const raw: unknown = JSON.parse(line)
		const container = objectValue(raw)
		const state = objectValue(container.State)
		const config = objectValue(container.Config)
		const labels = objectValue(config.Labels)
		const hostConfig = objectValue(container.HostConfig)
		const networkSettings = objectValue(container.NetworkSettings)
		if (typeof container.Id !== 'string' || state.Running !== true)
			throw new Error('Docker test container is not running')
		if (
			labels['com.docker.compose.project'] !== containers.project ||
			labels['com.docker.compose.service'] !== expectedServices[index]
		)
			throw new Error('Docker container does not belong to the test project')
		if (typeof hostConfig.NetworkMode !== 'string') throw new Error('Invalid Docker container network mode')
		const ports = networkSettings.Ports === null ? {} : objectValue(networkSettings.Ports)
		for (const bindings of Object.values(ports)) {
			if (bindings === null) continue
			if (!Array.isArray(bindings)) throw new Error('Invalid Docker port bindings')
			for (const value of bindings) {
				const binding = objectValue(value)
				if (binding.HostIp !== '127.0.0.1' && binding.HostIp !== '::1')
					throw new Error('Docker test ports must only bind to loopback')
			}
		}
		return { id: container.Id, networkMode: hostConfig.NetworkMode, ports }
	})
	if (new Set(inspected.map(({ id }) => id)).size !== ids.length)
		throw new Error('Docker test containers must be distinct')

	const [gateway, mongo1, mongo2, mongo3, mssql, redis] = inspected
	for (const member of [mongo1, mongo2, mongo3]) {
		if (member.networkMode !== `container:${gateway.id}`)
			throw new Error('MongoDB member does not share the gateway network')
	}
	const mongoHosts = new mongo.MongoClient(targets.mongoUri).options.hosts
	for (const { host, port } of mongoHosts) {
		if (host === undefined || port === undefined) throw new Error('MongoDB member must have a host and port')
		validateBinding(gateway.ports, port, { host, port })
	}
	for (const connection of targets.sqlConnections) validateBinding(mssql.ports, 1433, connection)
	validateBinding(redis.ports, 6379, targets.redis)
}
