import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

class ElementStub {
	value = ''
	checked = false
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
	const fetch = jest.fn((url: string, _options?: { body: string }) =>
		url === '/devtool/bootstrap' ? new Promise(() => {}) : Promise.resolve({ ok: true, json: async () => sample })
	)
	const context = vm.createContext({ document, fetch, localStorage: {}, console })
	vm.runInContext(readFileSync(path.resolve(__dirname, '../web/app.js'), 'utf8'), context)
	getElement('mo').value = 'MO1'
	getElement('limit').value = '10'
	vm.runInContext("state.token = 'test'; state.settings = {}; state.mos = ['MO1']", context)
	return { context, getElement, fetch }
}

it('selects MO style and color and suggests only its size ledger keys', () => {
	const { context, getElement } = fixture({})
	vm.runInContext("state.orders = [{moNo:'MO1',style:'S1',color:'RED',sizes:['08','09']}]", context)
	getElement('mo').value = 'MO1'
	getElement('mo').addEventListener.mock.calls.find(([event]) => event === 'input')?.[1]()
	expect(getElement('factory-style').value).toBe('S1')
	expect(getElement('color-sn').value).toBe('RED')
	expect(getElement('size-options').children.map((option) => option.value)).toEqual(['08', '09'])
})

it('filters MO and color options when choosing style first', () => {
	const { context, getElement } = fixture({})
	vm.runInContext(
		"state.orders = [{moNo:'MO1',style:'S1',color:'RED',sizes:['08']},{moNo:'MO2',style:'S1',color:'BLUE',sizes:['09']},{moNo:'MO3',style:'S2',color:'RED',sizes:[]}]",
		context
	)
	getElement('mo').value = ''
	getElement('factory-style').value = 'S1'
	getElement('factory-style').addEventListener.mock.calls.find(([event]) => event === 'change')?.[1]()
	expect(getElement('mo-options').children.map((option) => option.value)).toEqual(['MO1', 'MO2'])
	expect(getElement('color-sn').children.map((option) => option.value)).toEqual(['', 'BLUE', 'RED'])
})

it('rejects a size not in the selected MO ledger', async () => {
	const { context, getElement, fetch } = fixture({})
	vm.runInContext("state.orders = [{moNo:'MO1',style:'S1',color:'RED',sizes:['08']}]", context)
	getElement('size-numcode').value = '99'
	await vm.runInContext('fetchEpcs({ preventDefault() {} })', context)
	expect(fetch).not.toHaveBeenCalledWith('/devtool/sample', expect.anything())
	expect(getElement('scan-message').textContent).toMatch(/size/i)
})

it('sends the selected status, style and color and clears a sample when status changes', async () => {
	const { context, getElement, fetch } = fixture({
		flow: 'inbound',
		moNo: 'MO1',
		requested: 10,
		actual: 1,
		epcs: ['EPC1'],
		items: [{ epc: 'EPC1' }]
	})
	vm.runInContext("state.stockStatus.inbound = 'recalled'", context)
	getElement('factory-style').value = 'STYLE'
	getElement('color-sn').value = 'RED'
	await vm.runInContext('fetchEpcs({ preventDefault() {} })', context)
	const options = fetch.mock.calls.at(-1)?.[1]
	expect(options).toBeDefined()
	expect(JSON.parse(options!.body)).toMatchObject({
		flow: 'inbound',
		stockStatus: 'recalled',
		factoryShoesStyle: 'STYLE',
		colorSn: 'RED'
	})
	expect(getElement('send').disabled).toBe(false)
	vm.runInContext("setStockStatus('instock')", context)
	expect(getElement('send').disabled).toBe(true)
	expect(getElement('epc-count').textContent).toBe('0')
})

it('discards a pending sample when the status changes', async () => {
	const { context, getElement, fetch } = fixture({})
	let resolveResponse: (value: { ok: boolean; json: () => Promise<object> }) => void = () => {
		throw new Error('Sample request did not start')
	}
	fetch.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				resolveResponse = resolve
			})
	)
	const pending = vm.runInContext('fetchEpcs({ preventDefault() {} })', context)
	vm.runInContext("setStockStatus('instock')", context)
	resolveResponse({
		ok: true,
		json: async () => ({ flow: 'inbound', moNo: 'MO1', actual: 1, epcs: ['EPC1'], items: [{ epc: 'EPC1' }] })
	})
	await pending
	expect(getElement('send').disabled).toBe(true)
	expect(getElement('epc-count').textContent).toBe('0')
})

it('sends the selected outbound status independently of inbound', async () => {
	const { context, getElement, fetch } = fixture({ actual: 0, epcs: [], items: [] })
	vm.runInContext("state.stockStatus.inbound = 'recalled'; state.flow = 'outbound'; renderContext()", context)
	await vm.runInContext('fetchEpcs({ preventDefault() {} })', context)
	const options = fetch.mock.calls.at(-1)?.[1]
	expect(options).toBeDefined()
	expect(JSON.parse(options!.body)).toMatchObject({ flow: 'outbound', stockStatus: 'instock' })
})

it('filters color choices by style and invalidates the sampled EPCs', async () => {
	const { context, getElement } = fixture({
		flow: 'inbound',
		moNo: 'MO1',
		requested: 10,
		actual: 1,
		epcs: ['A'],
		items: [{ epc: 'A' }]
	})
	await vm.runInContext('fetchEpcs({ preventDefault() {} })', context)
	vm.runInContext(
		"state.orders = [{moNo:'MO1',style:'A',color:'RED',sizes:[]},{moNo:'MO2',style:'B',color:'BLUE',sizes:[]}]",
		context
	)
	getElement('factory-style').value = 'A'
	getElement('factory-style').addEventListener.mock.calls.find(([event]) => event === 'change')?.[1]()
	expect(getElement('color-sn').children.map((option) => option.value)).toEqual(['', 'RED'])
	expect(getElement('send').disabled).toBe(true)
})

it('ignores stale MO metadata after settings reload', async () => {
	const { context, getElement, fetch } = fixture({})
	let resolveOld: (value: { ok: boolean; json: () => Promise<object> }) => void = () => {
		throw new Error('Options request did not start')
	}
	fetch.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				resolveOld = resolve
			})
	)
	const pending = vm.runInContext('loadMos()', context)
	fetch.mockResolvedValueOnce({
		ok: true,
		json: async () => ({ orders: [{ moNo: 'MO2', style: 'CURRENT', color: 'BLUE', sizes: [] }] })
	})
	await vm.runInContext('loadMos()', context)
	resolveOld({ ok: true, json: async () => ({ orders: [{ moNo: 'MO1', style: 'STALE', color: 'RED', sizes: [] }] }) })
	await pending
	expect(getElement('factory-style').children.map((option) => option.value)).toEqual(['', 'CURRENT'])
})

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
