import upsertEpcsMatchSql from './upsert-epcs-match.sql'

describe('upsert EPC match SQL', () => {
	it('updates the actual MO and selected size without replacing the original MO', () => {
		const matchedUpdate = upsertEpcsMatchSql.match(/WHEN MATCHED[\s\S]*?THEN\s+UPDATE SET([\s\S]*?)WHEN NOT MATCHED/i)
		expect(matchedUpdate).not.toBeNull()
		expect(matchedUpdate[1]).toMatch(/target\.mo_no_actual\s*=\s*source\.mo_no/i)
		expect(matchedUpdate[1]).toMatch(/target\.size_numcode\s*=\s*source\.size_numcode/i)
		expect(matchedUpdate[1]).not.toMatch(/target\.mo_no\s*=/i)
		expect(upsertEpcsMatchSql).toMatch(/ISNULL\(target\.sync_id,\s*''\)\s*<>\s*ISNULL\(source\.sync_id,\s*''\)/i)
	})

	it('inserts the customer PO and sync marker into their respective columns', () => {
		const insert = upsertEpcsMatchSql.match(/INSERT\s*\(([\s\S]*?)\)\s*VALUES\s*\(([\s\S]*?)\s*'Y'/i)
		expect(insert).not.toBeNull()
		const columns = insert[1].split(',').map((column) => column.trim())
		const values = insert[2].split(',').map((value) => value.trim())
		expect(values[columns.indexOf('or_custpo')]).toBe('source.or_custpo')
		expect(values[columns.indexOf('sync_id')]).toBe('source.sync_id')
	})
})
