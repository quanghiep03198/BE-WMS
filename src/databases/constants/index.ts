// #region MSSQL Database Constants
function databaseName(defaultName: string, testEnvironmentKey: string): string {
	if (process.env.NODE_ENV !== 'test') return defaultName

	const testName = process.env[testEnvironmentKey]
	if (testName === undefined) return defaultName
	if (!/^[A-Za-z][A-Za-z0-9_]{0,122}_test$/.test(testName))
		throw new Error(`${testEnvironmentKey} must be a valid MSSQL database name ending in _test`)

	return testName
}

export const DATABASE_DATA_LAKE = databaseName('DV_DATA_LAKE', 'WMS_TEST_DATA_LAKE_DATABASE')
export const DATABASE_SYSCLOUD = databaseName('syscloud_vn', 'WMS_TEST_SYSCLOUD_DATABASE')
export const DATABASE_ERP = databaseName('wuerp_vnrd', 'WMS_TEST_ERP_DATABASE')

export const DATA_SOURCE_DATA_LAKE = 'DATA_LAKE' as const
export const DATA_SOURCE_SYSCLOUD = 'SYSCLOUD' as const
export const DATA_SOURCE_ERP = 'ERP' as const

export const DATABASE_SCHEMA = 'dbo' as const

export const DATA_SOURCE_DATA_LAKE_CENTRAL = 'DATA_SOURCE_DATA_LAKE_CENTRAL' as const

export enum RecordStatus {
	ACTIVE = 'Y',
	INACTIVE = 'N'
}

export enum LinkedServer {
	VA1 = 'DV_SERVER802',
	VB2 = 'DV_SERVER202',
	CA1 = 'DV_SERVER51'
}

// #endregion

// #region MongoDB Database Constants
export const DATA_WAREHOUSE_CONNECTION = 'DATA_WAREHOUSE' as const

export const DUPLICATE_KEY_ERROR_CODE = 11000 as const
