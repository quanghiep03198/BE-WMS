import './load-env.cjs'

export function env<T>(key: keyof ProcessEnv, options?: { serialize?: (value: string) => T; fallbackValue?: any }) {
	const value = process.env[key]
	if (!value) {
		if (options?.fallbackValue !== undefined) return options.fallbackValue
		return null
	}
	if (typeof options?.serialize === 'function') {
		return options.serialize(value)
	}
	return value.trim()
}
