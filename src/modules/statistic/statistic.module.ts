import { Module } from '@nestjs/common'

import { DefectiveGoodsModule } from '@modules/defective-goods/defective-goods.module'
import { FinishedGoodsModule } from '@modules/finished-goods/finished-goods.module'
import { InventoryModule } from '@modules/inventory/inventory.module'
import { StatisticController } from './statistic.controller'
import { StatisticService } from './statistic.service'

@Module({
	imports: [FinishedGoodsModule, InventoryModule, DefectiveGoodsModule],
	controllers: [StatisticController],
	providers: [StatisticService]
})
export class StatisticModule {}
