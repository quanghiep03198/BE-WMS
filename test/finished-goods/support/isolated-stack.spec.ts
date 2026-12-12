import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

type ComposeService = {
	network_mode?: string
	ports?: unknown[]
	volumes?: Array<{
		type: string
		source: string
		target: string
		read_only?: boolean
		bind?: { create_host_path?: boolean }
	}>
	user?: string
	secrets?: Array<{ source: string; target: string }>
	privileged?: boolean
	cap_add?: string[]
}

describe('isolated finished-goods Docker stack', () => {
	it('keeps the isolated namespace with only the approved read-only runner binds and private backup volume', () => {
		const guardDirectory = path.join(os.homedir(), 'finished-goods-contract', 'runner-guard')
		const secretFile = path.join(os.homedir(), 'finished-goods-contract', 'sql-secret')
		const output = execFileSync(
			'docker',
			[
				'compose',
				'--env-file',
				os.devNull,
				'--file',
				path.resolve(__dirname, '..', 'docker-compose.yaml'),
				'--project-name',
				'finished-goods-test-contract',
				'config',
				'--format',
				'json'
			],
			{
				env: {
					...process.env,
					COMPOSE_DISABLE_ENV_FILE: '1',
					FINISHED_GOODS_TEST_GUARD_DIR: guardDirectory,
					FINISHED_GOODS_TEST_SA_PASSWORD_FILE: secretFile,
					FINISHED_GOODS_TEST_SA_PASSWORD: `A1!${randomUUID()}`,
					FINISHED_GOODS_TEST_REDIS_PASSWORD: randomUUID()
				}
			}
		)
		const config = JSON.parse(output.toString()) as {
			services: Record<string, ComposeService>
			secrets: Record<string, { file: string }>
		}

		expect(Object.keys(config.services).sort()).toEqual([
			'gateway',
			'mongo1',
			'mongo2',
			'mongo3',
			'mssql',
			'redis',
			'runner'
		])
		expect(config.services.gateway.network_mode).toBe('none')
		for (const [name, service] of Object.entries(config.services)) {
			if (name !== 'gateway') expect(service.network_mode).toBe('service:gateway')
			expect(service.ports ?? []).toHaveLength(0)
			if (name === 'runner') {
				expect(service.user).toBe('1000:1000')
				expect(service.volumes).toEqual([
					expect.objectContaining({
						type: 'volume',
						source: 'dependencies',
						target: '/workspace/node_modules'
					}),
					expect.objectContaining({
						type: 'volume',
						source: 'blank_epc_backups',
						target: '/workspace/test/finished-goods/.backup/blank-epc'
					}),
					expect.objectContaining({
						type: 'bind',
						source: guardDirectory,
						target: '/run/finished-goods-guard',
						read_only: true
					})
				])
				expect(service.volumes[2].bind?.create_host_path ?? false).toBe(false)
				expect(service.secrets).toEqual([
					expect.objectContaining({
						source: 'finished_goods_test_sa_password',
						target: 'finished_goods_test_sa_password'
					})
				])
			} else {
				expect(service.volumes ?? []).toHaveLength(0)
				expect(service.secrets ?? []).toHaveLength(0)
			}
			expect(service.privileged ?? false).toBe(false)
			expect(service.cap_add ?? []).toHaveLength(0)
		}
		expect(config.secrets).toEqual({
			finished_goods_test_sa_password: expect.objectContaining({ file: secretFile })
		})
	})
})
