import { MODULE_METADATA } from '@nestjs/common/constants'
import { getModelToken } from '@nestjs/mongoose'

import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { MO_SWAP_UNIT_OF_WORK } from './application/ports/mo-swap-unit-of-work.port'
import { MO_SYNC_CDC_RECEIPTS } from './application/ports/mo-sync-cdc-receipt.port'
import { FinishedGoodsSagas } from './application/sagas'
import { ExchangeMoSaga } from './application/sagas/exchange-mo.saga'
import { UpsertEpcsMatchSaga } from './application/sagas/upsert-epcs-match.saga'
import { MoSyncCdcRecovery } from './application/services/mo-sync-cdc-recovery'
import { FinishedGoodsModule } from './finished-goods.module'
import { FinishedGoodsEpcMatchCdcHandler } from './infrastructure/cdc/epc-match.cdc'
import { MoSwapUnitOfWorkRepository } from './infrastructure/persistence/mongodb/repositories/mo-swap-unit-of-work.repository'
import { MoSyncCdcReceiptRepository } from './infrastructure/persistence/mongodb/repositories/mo-sync-cdc-receipt.repository'
import { MoSyncOutboxRepository } from './infrastructure/persistence/mongodb/repositories/mo-sync-outbox.repository'
import { MoSyncOutboxWorker } from './infrastructure/queues/mo-sync-outbox.worker'

jest.mock('./presentation/gateways/finished-goods.gateway', () => ({
	FinishedGoodsGateway: class FinishedGoodsGateway {}
}))

describe('FinishedGoodsModule MO sync composition', () => {
	it('registers the unit of work, receipt recovery, outbox repository, and worker', () => {
		const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, FinishedGoodsModule) as unknown[]

		expect(providers).toEqual(
			expect.arrayContaining([
				MoSyncOutboxRepository,
				MoSyncOutboxWorker,
				MoSyncCdcRecovery,
				FinishedGoodsEpcMatchCdcHandler,
				{ provide: MO_SWAP_UNIT_OF_WORK, useClass: MoSwapUnitOfWorkRepository },
				{ provide: MO_SYNC_CDC_RECEIPTS, useClass: MoSyncCdcReceiptRepository }
			])
		)
	})

	it('does not enqueue the same exchange or upsert through the legacy sagas', () => {
		expect(FinishedGoodsSagas).not.toContain(ExchangeMoSaga)
		expect(FinishedGoodsSagas).not.toContain(UpsertEpcsMatchSaga)
	})

	it('registers the shared Mongo outbox model used by intents and CDC receipts', () => {
		const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, FinishedGoodsModule) as Array<{
			providers?: Array<{ provide: unknown }>
		}>
		const modelToken = getModelToken('MoSyncOutbox', DATA_WAREHOUSE_CONNECTION)

		expect(imports.flatMap((item) => item.providers ?? []).some(({ provide }) => provide === modelToken)).toBe(true)
	})
})
