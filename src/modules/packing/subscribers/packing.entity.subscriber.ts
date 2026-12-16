import { InjectDataSource } from '@nestjs/typeorm'
import { DataSource, EntitySubscriberInterface, EventSubscriber, UpdateEvent } from 'typeorm'

import { DATA_SOURCE_DATA_LAKE_CENTRAL } from '@databases/constants'
import { PackingEntity } from '../entities/packing.entity'

@EventSubscriber()
export class PackingEntitySubscriber implements EntitySubscriberInterface<PackingEntity> {
	constructor(@InjectDataSource(DATA_SOURCE_DATA_LAKE_CENTRAL) dataSource: DataSource) {
		dataSource.subscribers.push(this)
	}

	listenTo() {
		return PackingEntity
	}

	beforeUpdate(event: UpdateEvent<PackingEntity>) {
		event.entity.updated = new Date()
	}
}
