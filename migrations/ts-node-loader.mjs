import { dirname, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import tsNode from 'ts-node'
import tsconfigPaths from 'tsconfig-paths'

const root = resolvePath(dirname(fileURLToPath(import.meta.url)), '..')
const config = tsconfigPaths.loadConfig(root)
if (config.resultType === 'failed') throw new Error(`Cannot load TypeScript paths: ${config.message}`)

const matchPath = tsconfigPaths.createMatchPath(config.absoluteBaseUrl, config.paths)
const service = tsNode.create({
	project: resolvePath(root, 'tsconfig.json'),
	transpileOnly: true,
	experimentalSpecifierResolution: 'node',
	compilerOptions: { rootDir: root }
})
const hooks = tsNode.createEsmHooks(service)

export async function resolve(specifier, context, nextResolve) {
	const matched = matchPath(specifier, undefined, undefined, ['.ts', '.js', '.json'])
	return hooks.resolve(matched ? pathToFileURL(matched).href : specifier, context, nextResolve)
}

export function load(url, context, nextLoad) {
	if (url.endsWith('.json') && !context.importAttributes?.type) {
		context = { ...context, importAttributes: { ...context.importAttributes, type: 'json' } }
	}
	return hooks.load(url, context, nextLoad)
}
