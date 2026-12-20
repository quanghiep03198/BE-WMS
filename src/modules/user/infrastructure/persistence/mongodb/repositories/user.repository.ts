import { Injectable, NotFoundException } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { hashSync } from 'bcrypt'
import type { Types } from 'mongoose'

import { env } from '@common/utils'
import { DATA_WAREHOUSE_CONNECTION } from '@databases/constants'
import { BaseMongoRepository } from '@modules/_base/repositories/base-mongo.abstract.repository'
import { IUserRepository } from '@modules/user/application/ports/user.repository.port'
import { IUser } from '@modules/user/domain/interfaces'
import { User, UserDocument, UserModel } from '../schemas/user.schema'

@Injectable()
export class UserRepository extends BaseMongoRepository<UserDocument> implements IUserRepository {
	constructor(@InjectModel(User.name, DATA_WAREHOUSE_CONNECTION) private readonly userModel: UserModel) {
		super(userModel)
	}

	override async createOne(payload: Partial<UserDocument>) {
		const hashedPassword = hashSync(
			payload.password,
			env<number>('SALT_ROUND', { serialize: (value) => Number.parseInt(value) })
		)

		payload.password = hashedPassword

		const user = await super.createOne(payload)
		return await this.findOne({ _id: user._id })
	}

	override async findAll() {
		return await super.findAll(
			{ is_system_user: false },
			null,
			{ lean: { virtuals: true, autopopulate: true } },
			true
		)
	}

	public async findByIds(ids: Types.ObjectId[] | string[]) {
		return await super.findAll({ _id: { $in: ids } })
	}

	public async findOrCreate(payload: { username: string; password: string }) {
		const user = await this.userModel.findOneWithDeleted({ username: payload.username })
		if (user) return user as unknown as IUser
		return await super.createOne({
			...payload,
			password: hashSync(
				payload.password,
				env<number>('SALT_ROUND', { serialize: (value) => Number.parseInt(value) })
			),
			display_name: payload.username,
			roles: []
		})
	}

	public async updatePassword(id: Types.ObjectId, newPassword: string) {
		const user = await this.userModel.findById(id)
		if (!user) throw new NotFoundException('User not found')
		user.password = hashSync(newPassword, env<number>('SALT_ROUND', { serialize: (value) => Number.parseInt(value) }))
		const updatedUser = await user.save()
		return {
			_id: updatedUser._id,
			username: updatedUser.username,
			display_name: updatedUser.display_name,
			roles: updatedUser.roles,
			is_system_user: updatedUser.is_system_user,
			deleted: updatedUser.deleted
		}
	}
}
