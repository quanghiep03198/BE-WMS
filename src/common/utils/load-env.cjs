/* eslint-disable */

// Read at runtime: production bundlers replace direct process.env.NODE_ENV references.

if (Reflect.get(process.env, 'NODE_ENV') !== 'test') {
	require('dotenv/config')
}
