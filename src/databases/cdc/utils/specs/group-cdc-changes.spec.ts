import { groupCdcChanges } from '..'

describe('CDC transaction grouping', () => {
	it('keeps the same command identifier in different transactions in order', () => {
		const changes = groupCdcChanges([
			{ operation: 'update', row: { mo: 'A' }, lsn: Buffer.from('01', 'hex'), commandId: Buffer.from('01', 'hex') },
			{ operation: 'update', row: { mo: 'B' }, lsn: Buffer.from('02', 'hex'), commandId: Buffer.from('01', 'hex') }
		])

		expect(changes).toEqual([
			{ operation: 'update', lsn: '01', data: [{ mo: 'A' }] },
			{ operation: 'update', lsn: '02', data: [{ mo: 'B' }] }
		])
	})
})
