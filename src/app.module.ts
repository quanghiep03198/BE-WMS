import { ClsPluginTransactional } from '@nestjs-cls/transactional'
import { TransactionalAdapterMongoose } from '@nestjs-cls/transactional-adapter-mongoose'
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm'
import { BullModule } from '@nestjs/bullmq'
import { CacheModule } from '@nestjs/cache-manager'
import { Module } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { APP_FILTER } from '@nestjs/core'
import { CqrsModule } from '@nestjs/cqrs'
import { EventEmitterModule } from '@nestjs/event-emitter'
import { getConnectionToken } from '@nestjs/mongoose'
import { ScheduleModule } from '@nestjs/schedule'
import { ThrottlerModule } from '@nestjs/throttler'
import { getDataSourceToken } from '@nestjs/typeorm'
import { ClsModule } from 'nestjs-cls'
import { AcceptLanguageResolver, HeaderResolver, I18nModule, QueryResolver } from 'nestjs-i18n'
import { LoggerModule, Params } from 'nestjs-pino'

// Schedule Tasks
import { AllExceptionsFilter } from '@common/filters'
import { BULLMQ_CONFIG_TOKEN, LOGGER_CONFIG_TOKEN } from '@configs/index'
import { AppController } from './app.controller'
import {
	AppConfig,
	CACHE_CONFIG_TOKEN,
	CDC_CONFIG_TOKEN,
	I18N_CONFIG_TOKEN,
	IApplicationConfigFactory,
	THROTTLER_CONFIG_TOKEN
} from './configs/index'
import { CdcModule, DatabaseModule, MssqlAvailabilityModule } from './databases'
import {
	DATA_SOURCE_DATA_LAKE,
	DATA_SOURCE_ERP,
	DATA_SOURCE_SYSCLOUD,
	DATA_WAREHOUSE_CONNECTION
} from './databases/constants'
import { MetricsModule } from './metrics/metrics.module'
// Feature modules
import { AuthModule } from './modules/auth/auth.module'
import { DefectiveGoodsModule } from './modules/defective-goods/defective-goods.module'
import { DepartmentModule } from './modules/department/department.module'
import { FilesModule } from './modules/files/files.module'
import { FinishedGoodsModule } from './modules/finished-goods/finished-goods.module'
import { InventoryModule } from './modules/inventory/inventory.module'
import { OrderModule } from './modules/order/order.module'
import { PackingModule } from './modules/packing/packing.module'
import { ProductSpecificationModule } from './modules/product-specification/product-specification.module'
import { ReportModule } from './modules/report/report.module'
import { RFIDDeviceModule } from './modules/rfid-device/rfid-device.module'
import { StatisticModule } from './modules/statistic/statistic.module'
import { ThirdPartyApiModule } from './modules/third-party-api/third-party-api.module'
import { TruckloadDeliveryModule } from './modules/truckload-delivery/truckload-delivery.module'
import { UserModule } from './modules/user/user.module'
import { WarehouseModule } from './modules/warehouse/warehouse.module'
import { RedisModule } from './redis/redis.module'
import { ScheduleTasks } from './tasks'

@Module({
	imports: [
		// * Core modules
		LoggerModule.forRootAsync({
			inject: [ConfigService],
			useFactory: (configService: ConfigService<IApplicationConfigFactory>) =>
				configService.getOrThrow<Params>(LOGGER_CONFIG_TOKEN)
		}),
		ConfigModule.forRoot({
			isGlobal: true,
			load: AppConfig.load(),
			envFilePath: process.env.NODE_ENV === 'test' ? '.env.test.local' : '.env',
			cache: true,
			validate: AppConfig.validate
		}),
		CqrsModule.forRoot(),
		RedisModule.forRoot(),
		DatabaseModule,
		MetricsModule,
		MssqlAvailabilityModule,
		CdcModule.registerAsync({
			inject: [ConfigService<IApplicationConfigFactory>],
			useFactory: (configService) => configService.getOrThrow(CDC_CONFIG_TOKEN)
		}),

		ScheduleModule.forRoot(),
		ClsModule.forRoot({
			plugins: [
				new ClsPluginTransactional({
					imports: [DatabaseModule],
					connectionName: DATA_SOURCE_DATA_LAKE,
					adapter: new TransactionalAdapterTypeOrm({
						dataSourceToken: getDataSourceToken(DATA_SOURCE_DATA_LAKE)
					})
				}),
				new ClsPluginTransactional({
					imports: [DatabaseModule],
					connectionName: DATA_SOURCE_SYSCLOUD,
					adapter: new TransactionalAdapterTypeOrm({
						dataSourceToken: getDataSourceToken(DATA_SOURCE_SYSCLOUD)
					})
				}),
				new ClsPluginTransactional({
					imports: [DatabaseModule],
					connectionName: DATA_SOURCE_ERP,
					adapter: new TransactionalAdapterTypeOrm({
						dataSourceToken: getDataSourceToken(DATA_SOURCE_ERP)
					})
				}),
				new ClsPluginTransactional({
					imports: [DatabaseModule],
					connectionName: DATA_WAREHOUSE_CONNECTION,
					adapter: new TransactionalAdapterMongoose({
						mongooseConnectionToken: getConnectionToken(DATA_WAREHOUSE_CONNECTION)
					})
				})
			]
		}),
		I18nModule.forRootAsync({
			inject: [ConfigService],
			useFactory: (configService: ConfigService<IApplicationConfigFactory>) =>
				configService.getOrThrow(I18N_CONFIG_TOKEN),
			resolvers: [
				{ use: QueryResolver, options: ['lng'] },
				new HeaderResolver(['X-Language']),
				AcceptLanguageResolver
			]
		}),
		CacheModule.registerAsync({
			isGlobal: true,
			inject: [ConfigService],
			useFactory: (configService: ConfigService<IApplicationConfigFactory>) =>
				configService.getOrThrow(CACHE_CONFIG_TOKEN)
		}),
		ThrottlerModule.forRootAsync({
			inject: [ConfigService],
			useFactory: (configService: ConfigService<IApplicationConfigFactory>) =>
				configService.getOrThrow(THROTTLER_CONFIG_TOKEN)
		}),
		BullModule.forRootAsync({
			inject: [ConfigService],
			useFactory: (configService: ConfigService<IApplicationConfigFactory>) =>
				configService.getOrThrow(BULLMQ_CONFIG_TOKEN)
		}),
		EventEmitterModule.forRoot({
			wildcard: false, // cho phép sử dụng các ký tự đại diện (wildcards) trong tên sự kiện. Ví dụ: (user.login, user.logout, user.signup) => wildcard = user.*.
			delimiter: '.',
			newListener: false,
			removeListener: true,
			maxListeners: 10,
			verboseMemoryLeak: true,
			ignoreErrors: false
		}),

		// * Feature modules
		FilesModule,
		AuthModule,
		DepartmentModule,
		OrderModule,
		PackingModule,
		ReportModule,
		FinishedGoodsModule,
		ThirdPartyApiModule,
		InventoryModule,
		UserModule,
		WarehouseModule,
		DefectiveGoodsModule,
		ProductSpecificationModule,
		StatisticModule,
		TruckloadDeliveryModule,
		RFIDDeviceModule
	],
	controllers: [AppController],
	providers: [
		...ScheduleTasks,
		{
			provide: APP_FILTER,
			useClass: AllExceptionsFilter
		}
	]
})
export class AppModule {}
