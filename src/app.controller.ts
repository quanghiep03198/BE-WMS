import { Controller, Get, HttpStatus, Res } from '@nestjs/common'
import { FastifyReply } from 'fastify'

@Controller()
export class AppController {
	constructor() {}

	@Get()
	index(@Res() reply: FastifyReply) {
		return reply.status(HttpStatus.OK).send({
			message: 'Ok',
			statusCode: HttpStatus.OK
		})
	}
}
