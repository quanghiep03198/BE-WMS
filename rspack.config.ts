import { defineConfig } from '@rspack/cli'
import { rspack, type Configuration, type Plugins } from '@rspack/core'
import { RunScriptWebpackPlugin } from 'run-script-webpack-plugin'
import nodeExternals from 'webpack-node-externals'
import path from 'path'

export default defineConfig((): Configuration => {
	const isDev = process.env.NODE_ENV !== 'production'

	const plugins: Plugins = [
		new rspack.CopyRspackPlugin({
			patterns: [
				{
					from: path.resolve(import.meta.dirname, 'src/i18n/**/*.json'),
					context: path.resolve(import.meta.dirname, 'src/i18n'),
					to: path.resolve(import.meta.dirname, 'dist/i18n')
				}
			]
		})
	]

	if (isDev)
		plugins.push(
			new RunScriptWebpackPlugin({
				name: 'main.cjs',
				autoRestart: false
			})
		)

	return {
		context: import.meta.dirname,
		target: 'node',
		entry: {
			main: isDev ? ['@rspack/core/hot/poll?100', './src/main.ts'] : './src/main.ts'
		},
		output: {
			clean: true,
			filename: '[name].cjs',
			chunkFilename: '[id].[contenthash].cjs',
			hotUpdateChunkFilename: '[id].[fullhash].hot-update.cjs',
			hotUpdateMainFilename: '[runtime].[fullhash].hot-update.json'
		},
		resolve: {
			extensions: ['...', '.ts', '.tsx', '.jsx'],
			alias: {
				'@common': path.resolve(import.meta.dirname, 'src/common'),
				'@configs': path.resolve(import.meta.dirname, 'src/configs'),
				'@databases': path.resolve(import.meta.dirname, 'src/databases'),
				'@generated': path.resolve(import.meta.dirname, 'src/generated'),
				'@i18n': path.resolve(import.meta.dirname, 'src/i18n'),
				'@modules': path.resolve(import.meta.dirname, 'src/modules'),
				'@redis': path.resolve(import.meta.dirname, 'src/redis'),
				'@tasks': path.resolve(import.meta.dirname, 'src/tasks')
			}
		},
		module: {
			rules: [
				{
					test: /\.ts$/,
					use: {
						loader: 'builtin:swc-loader',
						options: {
							detectSyntax: 'auto',
							jsc: {
								parser: {
									syntax: 'typescript',
									decorators: true,
									dynamicImport: true
								},
								transform: {
									legacyDecorator: true,
									decoratorMetadata: true
								}
							},
							module: { type: 'commonjs' }
						}
					}
				}
			]
		},
		optimization: {
			minimizer: [
				new rspack.SwcJsMinimizerRspackPlugin({
					minimizerOptions: {
						compress: {
							keep_classnames: true,
							keep_fnames: true
						},
						mangle: {
							keep_classnames: true,
							keep_fnames: true
						}
					}
				})
			]
		},
		plugins,
		devServer: {
			devMiddleware: {
				writeToDisk: true
			}
		},
		externalsType: 'commonjs',

		externals: [
			// @ts-ignore
			nodeExternals({
				allowlist: [/@rspack\/core\/hot\/poll/]
			})
		]
	}
})
