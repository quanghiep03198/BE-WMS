import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

describe('implicit environment loading policy', () => {
	const loaderPath = resolve(__dirname, '..', 'load-env.cjs')
	const sourceRoot = resolve(__dirname, '..', '..', '..')
	const loadDotenv = jest.fn()

	beforeEach(() => {
		jest.resetModules()
		loadDotenv.mockClear()
		jest.doMock('dotenv/config', () => {
			loadDotenv()
			return {}
		})
	})

	afterEach(() => {
		jest.restoreAllMocks()
		jest.dontMock('dotenv/config')
		jest.resetModules()
	})

	it.each(['production', 'development', undefined] as const)(
		'retains dotenv/config loading outside test mode (%s)',
		(mode) => {
			jest.replaceProperty<{ env: Partial<NodeJS.ProcessEnv> }, 'env'>(
				process,
				'env',
				mode === undefined ? {} : { NODE_ENV: mode }
			)
			jest.isolateModules(() => {
				require(loaderPath)
				require(loaderPath)
			})
			expect(loadDotenv).toHaveBeenCalledTimes(1)
		}
	)

	it('does not load dotenv/config in test mode, even with a configured dotenv path', () => {
		const environment: Partial<NodeJS.ProcessEnv> & { DOTENV_CONFIG_PATH: string } = {
			NODE_ENV: 'test',
			HOST: 'explicit-test-host',
			DOTENV_CONFIG_PATH: '.env'
		}
		jest.replaceProperty<{ env: Partial<NodeJS.ProcessEnv> }, 'env'>(process, 'env', environment)
		jest.isolateModules(() => require(loaderPath))
		expect(loadDotenv).not.toHaveBeenCalled()
	})

	it('reads only explicitly supplied values through the env utility in test mode', () => {
		jest.replaceProperty<{ env: Partial<NodeJS.ProcessEnv> }, 'env'>(process, 'env', {
			NODE_ENV: 'test',
			HOST: 'explicit-test-host'
		})
		jest.isolateModules(() => {
			const { env } = require('../env.util') as typeof import('../env.util')
			expect(env('HOST')).toBe('explicit-test-host')
			expect(env('PORT')).toBeNull()
		})
		expect(loadDotenv).not.toHaveBeenCalled()
	})

	it('keeps the test-mode gate effective in production bundles without emitting or executing an application', () => {
		// Rspack is ESM; use native Node rather than changing the project's Jest transforms.
		const script = `
			import { rspack } from '@rspack/core'
			import { runInNewContext } from 'node:vm'
			const compiler = rspack({
				mode: 'production',
				target: 'node',
				entry: ${JSON.stringify(loaderPath)},
				output: { path: ${JSON.stringify(resolve(sourceRoot, '..', '.guard-bundle-not-emitted'))}, filename: 'guard.cjs' },
				optimization: { minimize: false },
				externals: { 'dotenv/config': 'commonjs dotenv/config' }
			})
			let bundle = ''
			compiler.hooks.shouldEmit.tap('NoFileEmission', () => false)
			compiler.hooks.afterCompile.tap('CaptureLoader', compilation => {
				bundle = compilation.getAsset('guard.cjs').source.source().toString()
			})
			try {
				await new Promise((resolve, reject) => compiler.run((error, stats) => {
					if (error || !stats || stats.hasErrors()) reject(new Error('Loader-only compilation failed'))
					else resolve()
				}))
			} finally {
				await new Promise((resolve, reject) => compiler.close(error => error ? reject(error) : resolve()))
			}
			const execute = mode => {
				let calls = 0
				runInNewContext(bundle, {
					process: { env: { NODE_ENV: mode } },
					require: name => {
						if (name !== 'dotenv/config') throw new Error('Unexpected dependency')
						calls++
						return {}
					},
					module: { exports: {} }
				})
				return calls
			}
			process.stdout.write(JSON.stringify({ test: execute('test'), production: execute('production') }))
		`
		const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
			cwd: resolve(sourceRoot, '..'),
			stdio: ['ignore', 'pipe', 'pipe'],
			timeout: 30000,
			windowsHide: true
		})
		expect(JSON.parse(output.toString())).toEqual({ test: 0, production: 1 })
	})
})
