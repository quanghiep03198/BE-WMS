import { defineConfig } from '@rspack/cli'
import type { Configuration } from '@rspack/core'
import path from 'path'
import nodeExternals from 'webpack-node-externals'

const root = path.resolve(import.meta.dirname, '..')

// Node cannot run migrations/*.ts directly (tsconfig aliases, decorators, parameter properties),
// so the warehouse sync CLI is bundled the same way as the Nest app.
export default defineConfig((): Configuration => ({
	context: root,
	target: 'node',
	mode: 'none',
	entry: { run: './migrations/run.node.ts' },
	output: {
		// Kept outside /dist so it never interferes with the deployed Nest build (dist/main.cjs).
		path: path.resolve(root, 'migrations/dist'),
		clean: true,
		filename: '[name].cjs',
		chunkFilename: '[id].[contenthash].cjs'
	},
	// Keep __dirname pointing at the source folder, matching `bun run migrations/run.ts`.
	node: { __dirname: true, __filename: true },
	resolve: {
		extensions: ['...', '.ts'],
		alias: {
			'@common': path.resolve(root, 'src/common'),
			'@configs': path.resolve(root, 'src/configs'),
			'@databases': path.resolve(root, 'src/databases'),
			'@generated': path.resolve(root, 'src/generated'),
			'@i18n': path.resolve(root, 'src/i18n'),
			'@modules': path.resolve(root, 'src/modules'),
			'@redis': path.resolve(root, 'src/redis'),
			'@tasks': path.resolve(root, 'src/tasks')
		}
	},
	module: {
		parser: {
			// Keep `new URL('../.env', import.meta.url)` as a runtime path instead of emitting .env as an asset.
			javascript: { url: false }
		},
		rules: [
			{
				test: /\.ts$/,
				use: {
					loader: 'builtin:swc-loader',
					options: {
						detectSyntax: 'auto',
						jsc: {
							parser: { syntax: 'typescript', decorators: true, dynamicImport: true },
							transform: { legacyDecorator: true, decoratorMetadata: true }
						},
						module: { type: 'commonjs' }
					}
				}
			}
		]
	},
	optimization: { minimize: false },
	externalsType: 'commonjs',
	externals: [
		// @ts-ignore
		nodeExternals()
	]
}))
