import { Types } from 'mongoose'
import { z } from 'zod'

export const objectIdValidator = z
	.string()
	.refine((value) => Types.ObjectId.isValid(value), { message: 'Invalid ObjectId' })
	.transform((value) => new Types.ObjectId(value))
