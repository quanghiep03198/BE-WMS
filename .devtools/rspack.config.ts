import { defineConfig } from '@rspack/cli'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
export default defineConfig({
	context: root,
	target: 'node',
	mode: 'none',
	entry: {
		server: './.devtools/server.ts',
		'post-data': './.devtools/post-data.ts',
		'restore-tx': './.devtools/restore-tx.ts'
	},
	output: { path: path.resolve(root, '.devtools/dist'), filename: '[name].cjs', clean: true },
	resolve: { extensions: ['.ts', '.js', '.json'] },
	module: {
		parser: { javascript: { url: false } },
		rules: [
			{
				test: /\.ts$/,
				loader: 'builtin:swc-loader',
				options: { jsc: { parser: { syntax: 'typescript' } }, module: { type: 'commonjs' } }
			}
		]
	},
	optimization: { minimize: false },
	externalsType: 'commonjs',
	externals: [/^[^./\\]/]
})
