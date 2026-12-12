import type { MoSwapPlan } from '../../domain/models/mo-swap-plan'
import {
	MoSwapConcurrencyException,
	type IMoSwapUnitOfWork,
	type MoSwapRead,
	type MoSyncIntent
} from '../ports/mo-swap-unit-of-work.port'

export class MoSwapExecutor {
	constructor(private readonly unitOfWork: IMoSwapUnitOfWork) {}

	async execute<T>(
		load: () => Promise<MoSwapRead>,
		prepare: (
			read: MoSwapRead
		) =>
			| { plan: MoSwapPlan; intent: MoSyncIntent; result: T }
			| Promise<{ plan: MoSwapPlan; intent: MoSyncIntent; result: T }>
	): Promise<T> {
		for (let attempt = 1; ; attempt++) {
			const { plan, intent, result } = await prepare(await load())
			try {
				await this.unitOfWork.commit(plan, intent)
				return result
			} catch (error) {
				if (!(error instanceof MoSwapConcurrencyException) || attempt >= 3) throw error
			}
		}
	}
}
