import childProcess from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

export type IsolatedContainers = {
	project: string
	gateway: string
	mongoMembers: string[]
	mssql: string
	redis: string
	runner: string
}

function objectValue(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Docker inspection result')
	return value as Record<string, unknown>
}

function hostMountPath(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined
	const desktop = /^\/run\/desktop\/mnt\/host\/([a-z])\/(.*)$/i.exec(value)
	const windows = desktop ? `${desktop[1]}:\\${desktop[2].replaceAll('/', '\\')}` : value
	if (!/^[a-z]:[\\/]/i.test(windows)) return undefined
	return path.win32
		.normalize(windows)
		.replace(/[\\]+$/, '')
		.toLowerCase()
}

function approvedBindSource(destination: unknown): string | undefined {
	const base = process.env.LOCALAPPDATA && path.win32.join(process.env.LOCALAPPDATA, 'finished-goods-test')
	if (destination === '/run/finished-goods-guard')
		return hostMountPath(process.env.FINISHED_GOODS_TEST_GUARD_DIR || (base && path.win32.join(base, 'runner-guard')))
	if (destination === '/run/secrets/finished_goods_test_sa_password')
		return hostMountPath(
			process.env.FINISHED_GOODS_TEST_SA_PASSWORD_FILE ||
				(base && path.win32.join(base, 'secrets', 'finished_goods_test_sa_password'))
		)
	return undefined
}

function validateRunnerBinds(mounts: unknown[], runner: boolean): void {
	const destinations = new Set<unknown>()
	for (const value of mounts) {
		const mount = objectValue(value)
		const expected = approvedBindSource(mount.Destination)
		if (
			!runner ||
			mount.Type !== 'bind' ||
			mount.RW !== false ||
			!expected ||
			hostMountPath(mount.Source) !== expected ||
			destinations.has(mount.Destination)
		)
			throw new Error('Container has an unsafe mount')
		destinations.add(mount.Destination)
	}
}

function bindIdentity(value: unknown): string {
	const mount = objectValue(value)
	return JSON.stringify([mount.Type, mount.Source, mount.Destination, mount.RW])
}

export function validateIsolatedNetwork(containers: IsolatedContainers): {
	sqlContainerId: string
	sqlHostname: string
} {
	if (os.platform() !== 'win32') throw new Error('Docker inspection requires the local Windows named pipe')
	if (!/^finished-goods-test-[a-z0-9][a-z0-9-]*$/.test(containers.project))
		throw new Error('Invalid Docker test project')
	if (containers.mongoMembers.length !== 3) throw new Error('Three MongoDB members are required')
	const ids = [containers.gateway, ...containers.mongoMembers, containers.mssql, containers.redis, containers.runner]
	if (ids.some((id) => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) || new Set(ids).size !== ids.length)
		throw new Error('Docker container identifiers must be valid and distinct')

	const env = { ...process.env }
	const dockerOverrides = ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']
	for (const key of Object.keys(env)) if (dockerOverrides.includes(key.toUpperCase())) delete env[key]
	const format =
		'{"Id":{{json .Id}},"Hostname":{{json .Config.Hostname}},"Running":{{json .State.Running}},"Labels":{{json .Config.Labels}},' +
		'"NetworkMode":{{json .HostConfig.NetworkMode}},"Privileged":{{json .HostConfig.Privileged}},' +
		'"CapAdd":{{json .HostConfig.CapAdd}},"PidMode":{{json .HostConfig.PidMode}},' +
		'"IpcMode":{{json .HostConfig.IpcMode}},"Ports":{{json .NetworkSettings.Ports}},' +
		'"Networks":{{json .NetworkSettings.Networks}},' +
		'"MountTypes":[{{range $i, $m := .Mounts}}{{if $i}},{{end}}{{json $m.Type}}{{end}}],' +
		'"BindMounts":[{{$sep := ""}}{{range .Mounts}}{{if eq .Type "bind"}}{{$sep}}' +
		'{"Type":{{json .Type}},"Source":{{json .Source}},"Destination":{{json .Destination}},"RW":{{json .RW}}}' +
		'{{$sep = ","}}{{end}}{{end}}]}'
	let output: Buffer
	try {
		output = childProcess.execFileSync(
			'docker',
			['--host', 'npipe:////./pipe/docker_engine', 'inspect', '--format', format, ...ids],
			{ windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }
		)
	} catch {
		throw new Error('Unable to inspect isolated test containers through the local Docker named pipe')
	}
	const lines = output.toString().trim().split(/\r?\n/)
	if (lines.length !== ids.length) throw new Error('Docker inspection did not return every test container')
	const services = ['gateway', 'mongo1', 'mongo2', 'mongo3', 'mssql', 'redis', 'runner']
	const records = lines.map((line, index) => {
		const item = objectValue(JSON.parse(line) as unknown)
		const labels = objectValue(item.Labels)
		if (typeof item.Id !== 'string' || item.Running !== true) throw new Error('Test container is not running')
		if (
			labels['com.docker.compose.project'] !== containers.project ||
			labels['com.docker.compose.service'] !== services[index]
		)
			throw new Error('Container does not belong to the isolated test project')
		if (
			item.Privileged !== false ||
			(item.CapAdd !== null && (!Array.isArray(item.CapAdd) || item.CapAdd.length !== 0)) ||
			item.PidMode !== '' ||
			item.IpcMode !== 'private'
		)
			throw new Error('Container has unsafe privileges')
		if (
			!Array.isArray(item.MountTypes) ||
			item.MountTypes.some((type: unknown) => !['volume', 'bind'].includes(String(type)))
		)
			throw new Error('Container has an unsafe mount')
		const binds = item.BindMounts ?? []
		if (!Array.isArray(binds) || binds.length !== item.MountTypes.filter((type) => type === 'bind').length)
			throw new Error('Container has an unsafe mount')
		validateRunnerBinds(binds, index === 6)
		if (item.Ports !== null && Object.keys(objectValue(item.Ports)).length !== 0)
			throw new Error('Container has published ports')
		return item
	})
	if (new Set(records.map((item) => item.Id)).size !== ids.length) throw new Error('Test containers must be distinct')
	const [gateway, ...members] = records
	if (gateway.NetworkMode !== 'none' || Object.keys(objectValue(gateway.Networks)).join(',') !== 'none')
		throw new Error('Gateway must have only the none network')
	for (const member of members) {
		if (member.NetworkMode !== `container:${gateway.Id}` || Object.keys(objectValue(member.Networks)).length !== 0)
			throw new Error('Container must share the gateway network')
	}

	let containerIds: string[]
	let inventory: Record<string, unknown>[]
	try {
		const list = childProcess.execFileSync(
			'docker',
			['--host', 'npipe:////./pipe/docker_engine', 'ps', '-aq', '--no-trunc'],
			{
				windowsHide: true,
				env,
				stdio: ['ignore', 'pipe', 'pipe']
			}
		)
		containerIds = list.toString().trim().split(/\r?\n/).filter(Boolean)
		if (!containerIds.length || new Set(containerIds).size !== containerIds.length)
			throw new Error('Invalid container list')
		const mountFormat =
			'{"Id":{{json .Id}},"NetworkMode":{{json .HostConfig.NetworkMode}},' +
			'"Mounts":[{{range $i, $m := .Mounts}}{{if $i}},{{end}}' +
			'{"Type":{{json $m.Type}},"Name":{{json $m.Name}},' +
			'"Source":{{json $m.Source}},"Destination":{{json $m.Destination}},"RW":{{json $m.RW}}}{{end}}]}'
		const result = childProcess.execFileSync(
			'docker',
			['--host', 'npipe:////./pipe/docker_engine', 'inspect', '--format', mountFormat, ...containerIds],
			{ windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }
		)
		inventory = result
			.toString()
			.trim()
			.split(/\r?\n/)
			.map((line) => objectValue(JSON.parse(line) as unknown))
		if (inventory.length !== containerIds.length) throw new Error('Incomplete container inventory')
	} catch {
		throw new Error('Unable to inspect complete Docker volume inventory')
	}

	const testIds = new Set(records.map((record) => record.Id))
	const observedIds = new Set(inventory.map((record) => record.Id))
	if (
		observedIds.size !== containerIds.length ||
		containerIds.some((id) => !observedIds.has(id)) ||
		[...testIds].some((id) => !observedIds.has(id))
	)
		throw new Error('Incomplete Docker container inventory')
	const mountedBy = new Map<string, Set<unknown>>()
	const runnerBinds = (records[6].BindMounts ?? []) as unknown[]
	const protectedSources = runnerBinds.map((mount) => hostMountPath(objectValue(mount).Source))
	for (const container of inventory) {
		if (typeof container.NetworkMode !== 'string') throw new Error('Invalid container network inventory')
		if (!testIds.has(container.Id) && container.NetworkMode.startsWith('container:')) {
			const target = container.NetworkMode.slice('container:'.length)
			if (
				!target ||
				[...testIds].some((id) => typeof id === 'string' && (id.startsWith(target) || target.startsWith(id)))
			)
				throw new Error('Test network namespace is shared with another container')
		}
		if (!Array.isArray(container.Mounts)) throw new Error('Invalid Docker mount inventory')
		for (const value of container.Mounts) {
			const mount = objectValue(value)
			if (mount.Type === 'bind' && container.Id !== records[6].Id) {
				const source = hostMountPath(mount.Source)
				if (
					source &&
					protectedSources.some(
						(expected) =>
							source === expected || source.startsWith(`${expected}\\`) || expected.startsWith(`${source}\\`)
					)
				)
					throw new Error('Test bind source is shared with another container')
			}
			if (mount.Type !== 'volume') continue
			if (typeof mount.Name !== 'string' || !mount.Name) throw new Error('Invalid Docker volume name')
			const owners = mountedBy.get(mount.Name) ?? new Set()
			owners.add(container.Id)
			mountedBy.set(mount.Name, owners)
		}
	}
	const testVolumes = new Set<string>()
	for (const container of inventory) {
		if (!testIds.has(container.Id)) continue
		if (container.NetworkMode !== records.find((record) => record.Id === container.Id)?.NetworkMode)
			throw new Error('Test container network changed during inspection')
		const mounts = container.Mounts as unknown[]
		const expectedCount = (records.find((record) => record.Id === container.Id)?.MountTypes as unknown[]).length
		if (mounts.length !== expectedCount) throw new Error('Test container mounts changed during inspection')
		const expectedBinds = (records.find((record) => record.Id === container.Id)?.BindMounts ?? []) as unknown[]
		const actualBinds = mounts.filter((value) => objectValue(value).Type === 'bind')
		if (JSON.stringify(actualBinds.map(bindIdentity)) !== JSON.stringify(expectedBinds.map(bindIdentity)))
			throw new Error('Test container mounts changed during inspection')
		validateRunnerBinds(actualBinds, container.Id === records[6].Id)
		for (const value of mounts) {
			const mount = objectValue(value)
			if (mount.Type === 'bind') continue
			if (mount.Type !== 'volume' || typeof mount.Name !== 'string') throw new Error('Container has an unsafe mount')
			if ((mountedBy.get(mount.Name)?.size ?? 0) !== 1)
				throw new Error('Test volume is shared with another container')
			testVolumes.add(mount.Name)
		}
	}
	const sqlContainerId = records[4].Id
	const sqlHostname = records[4].Hostname
	if (typeof sqlContainerId !== 'string' || typeof sqlHostname !== 'string' || !sqlHostname)
		throw new Error('Invalid SQL container identity')
	if (!testVolumes.size) return { sqlContainerId, sqlHostname }
	let volumes: Record<string, unknown>[]
	try {
		const result = childProcess.execFileSync(
			'docker',
			[
				'--host',
				'npipe:////./pipe/docker_engine',
				'volume',
				'inspect',
				'--format',
				'{"Name":{{json .Name}},"Driver":{{json .Driver}},"Options":{{json .Options}},"Labels":{{json .Labels}}}',
				...testVolumes
			],
			{ windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }
		)
		volumes = result
			.toString()
			.trim()
			.split(/\r?\n/)
			.map((line) => objectValue(JSON.parse(line) as unknown))
	} catch {
		throw new Error('Unable to inspect test volumes')
	}
	if (volumes.length !== testVolumes.size || new Set(volumes.map((volume) => volume.Name)).size !== testVolumes.size)
		throw new Error('Incomplete test volume inventory')
	for (const volume of volumes) {
		if (typeof volume.Name !== 'string' || !testVolumes.has(volume.Name) || volume.Driver !== 'local')
			throw new Error('Invalid test volume')
		if (volume.Options !== null && Object.keys(objectValue(volume.Options)).length !== 0)
			throw new Error('Test volume must not use driver options')
		const labels = volume.Labels === null ? {} : objectValue(volume.Labels)
		if (labels['com.docker.volume.anonymous'] !== '' && labels['com.docker.compose.project'] !== containers.project)
			throw new Error('Test volume ownership is not verified')
	}
	return { sqlContainerId, sqlHostname }
}
