import { readFileSync } from 'node:fs'
import { join } from 'node:path'

describe('inoutbound translations', () => {
	it.each(['vi', 'en', 'cn', 'km'])(
		'BR-i18n: provides a manufacturing order ledger error message for %s',
		(language) => {
			const translations: { notification: Record<string, string> } = JSON.parse(
				readFileSync(join(process.cwd(), 'src', 'i18n', language, 'inoutbound.json'), 'utf8')
			)

			expect(translations.notification.update_manufacturing_order_ledger_failed).toEqual(expect.any(String))
			expect(translations.notification.update_manufacturing_order_ledger_failed.trim()).not.toBe('')
		}
	)

	it.each([
		['en', 'no_finished_goods_epc_updated'],
		['en', 'stock_transaction_not_rollbackable'],
		['cn', 'no_finished_goods_epc_updated'],
		['cn', 'stock_transaction_not_rollbackable'],
		['km', 'no_finished_goods_epc_updated'],
		['km', 'stock_transaction_not_rollbackable']
	])('BR-i18n: provides %s translation for %s', (language, key) => {
		const translations: { notification: Record<string, string> } = JSON.parse(
			readFileSync(join(process.cwd(), 'src', 'i18n', language, 'inoutbound.json'), 'utf8')
		)

		expect(translations.notification[key]).toEqual(expect.any(String))
		expect(translations.notification[key].trim()).not.toBe('')
	})

	it.each(['vi', 'en', 'cn', 'km'])('BR-i18n: sorts notification keys for %s', (language) => {
		const translations: { notification: Record<string, string> } = JSON.parse(
			readFileSync(join(process.cwd(), 'src', 'i18n', language, 'inoutbound.json'), 'utf8')
		)
		const keys = Object.keys(translations.notification)

		expect(keys).toEqual([...keys].sort())
	})
})
