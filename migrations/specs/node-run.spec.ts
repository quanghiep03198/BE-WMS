import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

describe('Node migration CLI', () => {
	const registration = pathToFileURL(resolve('migrations/register-ts-node.mjs')).href

	it('shows help through the TypeScript loader without connecting to databases', () => {
		const result = spawnSync(process.execPath, ['--import', registration, resolve('migrations/run.ts'), '--help'], {
			encoding: 'utf8',
			timeout: 30000
		})

		expect(result.error).toBeUndefined()
		if (result.status !== 0) throw new Error(result.stderr)
		expect(result.stderr).not.toContain('ExperimentalWarning: `--experimental-loader`')
		expect(result.stdout).toContain('Usage:')
	})

	it('loads the migration env file instead of the root env or inherited variables', () => {
		const dir = mkdtempSync(join(resolve('migrations'), '.node-env-test-'))
		const migrations = join(dir, 'migrations')
		const helpers = join(migrations, 'helpers')
		const rootEnv = join(dir, '.env')
		const migrationEnv = join(migrations, '.env')
		const helper = join(helpers, 'migration-env.ts')
		try {
			mkdirSync(helpers, { recursive: true })
			writeFileSync(rootEnv, 'DB_HOST=root-host\n')
			writeFileSync(migrationEnv, 'DB_HOST=migration-host\n')
			copyFileSync(resolve('migrations/helpers/migration-env.ts'), helper)
			const result = spawnSync(
				process.execPath,
				[
					'--import',
					registration,
					'--input-type=module',
					'-e',
					`import { loadMigrationEnv } from ${JSON.stringify(pathToFileURL(helper).href)}; console.log(JSON.stringify(loadMigrationEnv()))`
				],
				{ cwd: dir, env: { ...process.env, DB_HOST: 'inherited-host' }, encoding: 'utf8', timeout: 30000 }
			)

			expect(result.error).toBeUndefined()
			if (result.status !== 0) throw new Error(result.stderr)
			expect(JSON.parse(result.stdout)).toEqual({ DB_HOST: 'migration-host' })

			writeFileSync(rootEnv, 'WAREHOUSE_ROOT_TEST_SENTINEL=from-root\n')
			const env = { ...process.env }
			delete env.WAREHOUSE_ROOT_TEST_SENTINEL
			const entry = pathToFileURL(resolve('migrations/run.ts')).href
			const imports = spawnSync(
				process.execPath,
				[
					'--import',
					registration,
					'--input-type=module',
					'-e',
					`await import(${JSON.stringify(entry)}); console.log(process.env.WAREHOUSE_ROOT_TEST_SENTINEL ?? 'not-loaded')`
				],
				{ cwd: dir, env, encoding: 'utf8', timeout: 30000 }
			)

			expect(imports.error).toBeUndefined()
			if (imports.status !== 0) throw new Error(imports.stderr)
			expect(imports.stdout.trim()).toBe('not-loaded')
		} finally {
			unlinkSync(helper)
			unlinkSync(migrationEnv)
			unlinkSync(rootEnv)
			rmdirSync(helpers)
			rmdirSync(migrations)
			rmdirSync(dir)
		}
	})
})
