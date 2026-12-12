import type { ConfigModuleOptions } from '@nestjs/config'

export function getEnvironmentFileOptions(
	runtimeEnvironment: string | undefined
): Pick<ConfigModuleOptions, 'envFilePath' | 'ignoreEnvFile'> {
	// Tests must supply configuration explicitly; no environment file is selected.
	return runtimeEnvironment === 'test' ? { ignoreEnvFile: true } : { envFilePath: ['.env'] }
}
