// import { DefectiveGoodsSyncId1793011200000 } from '@databases/migrations/1793011200000-defective-goods-sync-id'

import { registerAs } from '@nestjs/config'
import { type TypeOrmModuleOptions } from '@nestjs/typeorm'
import { RedisOptions } from 'ioredis'

import { env, stringToBoolean } from '@common/utils'
import { DATABASE_SCHEMA } from '@databases/constants'
import { InvDefectiveGoods1757390824605 } from '@databases/migrations/1757390824605-inv_defective_goods'
import { TruckloadDelivery1762756390180 } from '@databases/migrations/1762756390180-truckload-delivery'
import { TruckloadDeliveryDdd1790726400000 } from '@databases/migrations/1790726400000-truckload-delivery-ddd'
import { DefectiveDescriptionUnicode1790726400001 } from '@databases/migrations/1790726400001-defective-description-unicode'

export const MSSQL_CONFIG_TOKEN = Symbol('mssql')

export default registerAs(MSSQL_CONFIG_TOKEN, (): TypeOrmModuleOptions => ({
	type: 'mssql',
	host: env('DB_HOST'),
	port: env('DB_PORT', { serialize: (value): number => Number.parseInt(value) }),
	username: env('DB_USERNAME'),
	password: env('DB_PASSWORD'),
	schema: DATABASE_SCHEMA,
	migrations: [
		InvDefectiveGoods1757390824605,
		TruckloadDelivery1762756390180,
		TruckloadDeliveryDdd1790726400000,
		DefectiveDescriptionUnicode1790726400001
	],
	autoLoadEntities: true,
	synchronize: false,
	logging: ['error'],
	connectionTimeout: 5000,
	requestTimeout: 30000,
	cache: {
		type: 'ioredis',
		options: {
			host: env('REDIS_HOST'),
			port: env('REDIS_PORT', { serialize: (value): number => Number.parseInt(value) }),
			db: env('REDIS_DB', { fallbackValue: 0, serialize: (value): number => Number.parseInt(value) }),
			password: env('REDIS_PASSWORD')
		} satisfies RedisOptions,
		ignoreErrors: false
	},
	pool: {
		/**
		 * * Số lượng kết nối tối đa trong pool. Thường được tính bằng số lượng lõi CPU hoặc dựa trên tải dự kiến và tài nguyên có sẵn.
		 */
		max: 24,
		/**
		 * * Số lượng kết nối tối thiểu trong pool. Giữ một số lượng kết nối tối thiểu giúp giảm độ trễ khi cần thiết lập kết nối mới, đặc biệt là trong các ứng dụng có tải cao.
		 */
		min: 5,
		/**
		 * * Thời gian tối đa (tính bằng ms) mà pool sẽ giữ một kết nối không hoạt động trước khi đóng nó. Điều này giúp quản lý tài nguyên hiệu quả, đặc biệt là trong các ứng dụng có tải thay đổi.
		 */
		idleTimeoutMillis: 30000,
		/**
		 * * Thời gian tối đa (tính bằng ms) mà pool sẽ chờ để có được một kết nối trước khi ném ra lỗi. Điều này giúp tránh tình trạng treo ứng dụng khi tất cả các kết nối đều bận.
		 */
		acquireTimeoutMillis: 30000
	},
	options: {
		trustServerCertificate: env('DB_TRUST_SERVER_CERTIFICATE', { serialize: stringToBoolean }),
		encrypt: false,
		enableArithAbort: true,
		connectTimeout: env('DB_CONNECTION_TIMEOUT', { serialize: (value): number => Number.parseInt(value) }),
		abortTransactionOnError: true,
		isolation: 'SNAPSHOT' // * Đặt mức độ cô lập mặc định cho các giao dịch. SNAPSHOT giúp giảm khả năng bị deadlock và cải thiện hiệu suất trong các môi trường có nhiều giao dịch đồng thời.
	},
	extra: {
		acquireTimeout: 30000 // * Thời gian tối đa (tính bằng ms) mà pool sẽ chờ để có được một kết nối trước khi ném ra lỗi.
	}
}))
