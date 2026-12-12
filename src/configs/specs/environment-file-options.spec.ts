import fs from 'node:fs'

describe('AppModule environment file policy', () => {
	afterEach(() => jest.restoreAllMocks())

	it('disables implicit files in test mode without selecting .env.test', async () => {
		const { getEnvironmentFileOptions } = await import('../environment-file-options')
		expect(getEnvironmentFileOptions('test')).toEqual({ ignoreEnvFile: true })
		const { ConfigModule } = await import('@nestjs/config')
		jest.replaceProperty<{ env: Partial<NodeJS.ProcessEnv> }, 'env'>(process, 'env', {
			NODE_ENV: 'test',
			HOST: 'explicit-test-host'
		})
		jest.spyOn(fs, 'existsSync').mockReturnValue(true)
		const read = jest.spyOn(fs, 'readFileSync').mockImplementation(() => {
			throw new Error('Implicit environment-file reading is forbidden')
		})
		const validate = jest.fn((config: Record<string, unknown>) => {
			expect(config.HOST).toBe('explicit-test-host')
			return config
		})

		await ConfigModule.forRoot({ ...getEnvironmentFileOptions('test'), validate })
		expect(read).not.toHaveBeenCalled()
		expect(validate).toHaveBeenCalledTimes(1)
	})

	it.each(['production', 'development', undefined])(
		'retains the existing default file outside test mode (%s)',
		async (mode) => {
			const { getEnvironmentFileOptions } = await import('../environment-file-options')
			expect(getEnvironmentFileOptions(mode)).toEqual({ envFilePath: ['.env'] })
		}
	)
})
