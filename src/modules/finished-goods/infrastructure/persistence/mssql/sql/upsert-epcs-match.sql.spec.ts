import upsertEpcsMatchSql from './upsert-epcs-match.sql'

describe('upsert EPC match SQL', () => {
	it('preserves the original MO when the same update is replayed', () => {
		expect(upsertEpcsMatchSql).toMatch(
			/target\.mo_no_actual\s*=\s*CASE\s+WHEN\s+target\.mo_no\s*=\s*source\.mo_no\s+THEN\s+target\.mo_no_actual\s+ELSE\s+target\.mo_no\s+END/i
		)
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
