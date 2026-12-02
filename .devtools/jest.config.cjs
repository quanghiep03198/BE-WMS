const { jest: base } = require('../package.json')

module.exports = {
	...base,
	rootDir: '..',
	testRegex: '[\\\\/]\\.devtools[\\\\/]specs[\\\\/].*\\.spec\\.ts$',
	transformIgnorePatterns: [
		'node_modules/.pnpm/(?!(flat|nanoid|cookie)@)',
		'node_modules/(?!.pnpm|flat|nanoid|cookie)'
	]
}
