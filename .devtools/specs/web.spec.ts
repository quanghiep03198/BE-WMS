import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

class ElementStub {
	value = ''
	textContent = ''
	className = ''
	disabled = false
	children: ElementStub[] = []
	classList = { add: jest.fn(), remove: jest.fn(), toggle: jest.fn() }
	addEventListener = jest.fn()
	checkValidity = () => true
	querySelector = () => new ElementStub()
	append = (child: ElementStub) => this.children.push(child)
	replaceChildren = (...children: ElementStub[]) => {
		this.children = children
	}
}

function fixture(sample: object) {
	const elements = new Map<string, ElementStub>()
	const getElement = (id: string) => {
		if (!elements.has(id)) elements.set(id, new ElementStub())
		return elements.get(id)!
	}
	const document = {
		getElementById: getElement,
		querySelectorAll: () => [],
		createElement: () => new ElementStub(),
		createDocumentFragment: () => new ElementStub()
	}
	const fetch = jest.fn((url: string) =>
		url === '/devtool/bootstrap'
			? new Promise(() => {})
			: Promise.resolve({ ok: true, json: async () => sample })
	)
	const context = vm.createContext({ document, fetch, localStorage: {}, console })
	vm.runInContext(readFileSync(path.resolve(__dirname, '../web/app.js'), 'utf8'), context)
	getElement('mo').value = 'MO1'
	getElement('limit').value = '10'
	vm.runInContext("state.token = 'test'; state.settings = {}; state.mos = ['MO1']", context)
	return { context, getElement }
}

it('rejects an outdated sample response rather than enabling send with an empty table', async () => {
	const { context, getElement } = fixture({ moNo: 'MO1', actual: 1, epcs: ['EPC1'] })
	await vm.runInContext('fetchEpcs({ preventDefault() {} })', context)

	expect(getElement('scan-message').textContent).toMatch(/khởi động lại/i)
	expect(getElement('send').disabled).toBe(true)
	expect(getElement('epc-count').textContent).toBe('0')
})

it('renders a current sample with the EPC details', async () => {
	const { context, getElement } = fixture({
		moNo: 'MO1',
		requested: 10,
		actual: 1,
		epcs: ['EPC1'],
		items: [{ epc: 'EPC1', factory_shoes_style: 'STYLE', color_sn: 'RED', size_numcode: '08.5' }]
	})
	await vm.runInContext('fetchEpcs({ preventDefault() {} })', context)

	const rows = getElement('epc-rows').children[0].children
	expect(rows[0].children.map((cell) => cell.textContent)).toEqual(['EPC1', 'MO1', 'STYLE', 'RED', '08.5'])
	expect(getElement('send').disabled).toBe(false)
})
