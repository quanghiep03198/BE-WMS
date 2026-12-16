import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm'

import { DATABASE_SCHEMA } from '@databases/constants'

@Entity({ name: 'sample', database: 'master', schema: DATABASE_SCHEMA, synchronize: false })
export class SampleEntity {
	@PrimaryGeneratedColumn()
	id: number

	@Column()
	firstName: string

	@Column()
	lastName: string

	@Column()
	email: string
}
