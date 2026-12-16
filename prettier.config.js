// @ts-check

/**
 * @type {import('prettier').Config}
 */
export default {
	useTabs: true,
	tabWidth: 3,
	trailingComma: 'none',
	endOfLine: 'auto',
	singleQuote: true,
	printWidth: 120,
	jsxSingleQuote: true,
	bracketSameLine: true,
	bracketSpacing: true,
	arrowParens: 'always',
	semi: false,
	plugins: ['@ianvs/prettier-plugin-sort-imports'],
	importOrder: [
		'<THIRD_PARTY_MODULES>',
		'<BUILTIN_MODULES>',
		'',
		'^(@common|@configs|@databases|@generated|@i18n|@modules|@redis|@tasks)/',
		'^[.]'
	],
	importOrderParserPlugins: ['typescript', 'jsx', 'decorators-legacy'],
	importOrderTypeScriptVersion: '5.0.0',
	importOrderCaseSensitive: false,
	overrides: [
		{
			files: '**/*.d.ts',
			options: {
				importOrder: []
			}
		}
	]
}
