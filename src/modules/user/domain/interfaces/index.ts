import { UserRole } from '../constants'

export interface IUser {
	_id: TObjectId
	username: string
	deleted: boolean
	display_name: string
	roles: Array<UserRole>
	is_system_user: boolean
	password?: string
	email?: string
	avatar?: string
	is_active?: boolean
	created_by?: unknown
	updated_by?: unknown
	user_code_updated?: string
	user_name_updated?: string
	authenticate?: (password: string) => boolean
}
