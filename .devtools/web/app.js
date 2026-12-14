'use strict'

const $ = (id) => document.getElementById(id)
const state = {
	token: '',
	settings: null,
	devices: [],
	page: 'scan',
	flow: 'inbound',
	resetFlow: 'inbound',
	device: { inbound: 'GL4_101', outbound: 'GL4_103' },
	stockStatus: { inbound: 'new', outbound: 'instock' },
	orders: [],
	mos: [],
	sample: null,
	rows: [],
	samplePage: 0,
	txPage: 0,
	version: 0,
	moVersion: 0,
	txVersion: 0,
	sampling: false,
	sending: false,
	restoring: false,
	loadingTx: false,
	previewing: false,
	preview: null
}
const STORAGE_KEY = 'wms.rfid-lab.settings'
const EPC_PAGE_SIZE = 100
const TX_PAGE_SIZE = 25

function message(id, text = '', kind = '') {
	const target = $(id)
	target.textContent = text
	target.className = `message${kind ? ` ${kind}` : ''}${text ? '' : ' hidden'}`
}
function failure(error) {
	let text = error.message || 'Thao tác thất bại.'
	if (error.completed) text += `\nĐã hoàn tất: ${error.completed.join(' → ') || 'chưa có bước nào'}.`
	if (error.failedPhase) text += `\nBước lỗi: ${error.failedPhase}.`
	if (error.outcomeUnknown) text += '\nKết quả có thể đã thay đổi ở hệ thống đích. Cần đối soát trước khi thử lại.'
	return text
}
async function api(route, input) {
	let response
	let data
	try {
		response = await fetch(`/devtool/${route}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-Devtool-Token': state.token },
			body: JSON.stringify({ ...input, settings: { ...state.settings } })
		})
		data = await response.json()
	} catch {
		throw Object.assign(new Error('Mất kết nối với devtool. Kiểm tra trạng thái trước khi thử lại.'), {
			outcomeUnknown: route === 'send' || route === 'restore/execute'
		})
	}
	if (!response.ok) throw Object.assign(new Error(data.message || `HTTP ${response.status}`), data)
	return data
}
function cell(row, value, className = '') {
	const td = document.createElement('td')
	td.textContent = String(value ?? '')
	td.className = className
	row.append(td)
	return td
}
function syncControls() {
	const locked = state.sending || state.restoring
	document.querySelectorAll('[data-lock]').forEach((el) => {
		el.disabled = locked || !state.token
	})
	for (const id of ['factory-style', 'color-sn']) $(id).disabled = locked || !state.token || !state.orders.length
	$('size-numcode').disabled = locked || !state.token || !selectedOrder()
	$('fetch-epcs').disabled =
		locked || state.sampling || !state.mos.includes($('mo').value.trim()) || !$('limit').checkValidity()
	$('fetch-epcs').textContent = state.sampling ? 'Đang lấy EPC...' : 'Lấy EPC'
	$('send').disabled = locked || !state.sample?.epcs.length
	$('send').textContent = state.sending ? 'Đang gửi...' : `Gửi ${state.sample?.actual || 0} EPC`
	$('refresh-tx').disabled = locked || state.loadingTx
	$('confirm-restore').disabled = locked || !state.preview?.reversible
	$('confirm-restore').textContent = state.restoring
		? 'Đang hoàn tác...'
		: `Xác nhận hoàn tác ${state.preview?.epcCount || 0} EPC`
	document.querySelectorAll('[data-inspect]').forEach((el) => {
		el.disabled = locked || state.previewing
	})
}
function invalidateSample() {
	state.version++
	state.sample = null
	state.samplePage = 0
	state.sampling = false
	$('send-details').classList.add('hidden')
	renderEpcs()
	syncControls()
}
function renderEpcs() {
	const sample = state.sample
	const count = sample?.actual || 0
	$('epc-count').textContent = String(count)
	$('sample-context').textContent = sample
		? `${sample.moNo}${sample.sizeNumcode ? ` · size ${sample.sizeNumcode}` : ''} · yêu cầu ${sample.requested} · thực tế ${count}`
		: 'Xem dữ liệu đã lấy trước khi gửi.'
	$('epc-empty').classList.toggle('hidden', count > 0)
	$('epc-results').classList.toggle('hidden', count === 0)
	const emptyTitle = $('epc-empty').querySelector('strong')
	emptyTitle.textContent = state.sampling ? 'Đang lấy EPC...' : sample ? 'Không có EPC phù hợp' : 'Chưa có EPC'
	const rows = document.createDocumentFragment()
	const start = state.samplePage * EPC_PAGE_SIZE
	for (const item of (sample?.items || []).slice(start, start + EPC_PAGE_SIZE)) {
		const row = document.createElement('tr')
		cell(row, item.epc, 'mono')
		cell(row, sample.moNo, 'mono')
		cell(row, item.factory_shoes_style, 'mono')
		cell(row, item.color_sn, 'mono')
		cell(row, item.size_numcode, 'mono')
		rows.append(row)
	}
	$('epc-rows').replaceChildren(rows)
	$('epc-range').textContent = count ? `${start + 1}–${Math.min(start + EPC_PAGE_SIZE, count)} / ${count} EPC` : ''
	$('epc-prev').disabled = start === 0
	$('epc-next').disabled = start + EPC_PAGE_SIZE >= count
}
function renderContext() {
	$('source-name').textContent = state.settings.database
	$('endpoint').textContent = `${state.settings.apiBaseUrl}/api/rfid/${state.flow}/post-data`
	$('new-status-label').textContent = state.flow === 'inbound' ? 'Mới' : 'Chưa nhập'
	for (const radio of document.querySelectorAll('[data-status]'))
		radio.checked = radio.value === state.stockStatus[state.flow]
	$('epc-source').textContent =
		state.stockStatus[state.flow] === 'new'
			? 'finished_goods_epcs_match − finished_goods_epcs'
			: state.stockStatus[state.flow] === 'deleted'
				? 'finished_goods_epcs · deleted: true'
				: `finished_goods_epcs · status: ${state.stockStatus[state.flow]} · scannable: true`
	for (const button of document.querySelectorAll('[data-flow]')) {
		button.classList.toggle('selected', button.dataset.flow === state.flow)
		button.setAttribute('aria-selected', String(button.dataset.flow === state.flow))
	}
	const devices = state.devices.filter((device) => device.flow === state.flow)
	$('device').replaceChildren(
		...devices.map((device) => {
			const option = document.createElement('option')
			option.value = device.key
			option.textContent = device.key
			return option
		})
	)
	$('device').value = state.device[state.flow]
	$('device-sn').textContent = `SN · ${devices.find((device) => device.key === state.device[state.flow])?.sn || ''}`
}
function setOptions(id, values, selected = '') {
	const options = ['', ...values].map((value) => {
		const option = document.createElement('option')
		option.value = value
		option.textContent = value || 'Tất cả'
		return option
	})
	$(id).replaceChildren(...options)
	$(id).value = selected
}
function selectedOrder() {
	return state.orders.find((order) => order.moNo === $('mo').value.trim())
}
function updateOrderFilters(preferredColor = $('color-sn').value) {
	const style = $('factory-style').value
	const color = preferredColor
	const availableColors = [
		...new Set(
			state.orders
				.filter((order) => !style || order.style === style)
				.map((order) => order.color)
				.filter(Boolean)
		)
	].sort()
	const selectedColor = availableColors.includes(color) ? color : ''
	setOptions('color-sn', availableColors, selectedColor)
	const matches = state.orders.filter(
		(order) => (!style || order.style === style) && (!selectedColor || order.color === selectedColor)
	)
	$('mo-options').replaceChildren(
		...matches.map((order) => {
			const option = document.createElement('option')
			option.value = order.moNo
			return option
		})
	)
	const order = selectedOrder()
	if (order && !matches.includes(order)) $('mo').value = ''
	const selected = selectedOrder()
	$('size-options').replaceChildren(
		...(selected?.sizes || []).map((size) => {
			const option = document.createElement('option')
			option.value = size
			return option
		})
	)
	if (!selected || !selected.sizes.includes($('size-numcode').value.trim())) $('size-numcode').value = ''
	$('options-hint').textContent =
		selected && (!selected.style || !selected.color)
			? 'MO thiếu Hình thể hoặc Màu.'
			: selected && !selected.sizes.length
				? 'MO không có danh sách Size.'
				: 'Chọn MO hoặc Hình thể để lọc.'
	syncControls()
}
function setStockStatus(status) {
	state.stockStatus[state.flow] = status
	invalidateSample()
	message('scan-message')
	renderContext()
}
async function loadMos() {
	const version = ++state.moVersion
	state.mos = []
	state.orders = []
	$('mo').value = ''
	$('mo-options').replaceChildren()
	setOptions('factory-style', [])
	updateOrderFilters()
	$('mo-hint').textContent = 'Đang tải MO UGG...'
	invalidateSample()
	try {
		const result = await api('mos')
		if (version !== state.moVersion) return
		if (!Array.isArray(result.orders)) throw new Error('Dữ liệu MO không hợp lệ. Hãy khởi động lại devtool.')
		state.orders = result.orders
		state.mos = result.orders.map((order) => order.moNo)
		setOptions('factory-style', [...new Set(result.orders.map((order) => order.style).filter(Boolean))].sort())
		updateOrderFilters()
		$('mo-hint').textContent = `${result.orders.length} MO UGG từ manufacturing_orders`
		if (!result.orders.length) message('scan-message', 'Không có MO UGG.')
	} catch (error) {
		if (version !== state.moVersion) return
		$('mo-hint').textContent = 'Không tải được MO. Kiểm tra Mongo local và data source.'
		message('scan-message', failure(error), 'error')
	} finally {
		if (version === state.moVersion) syncControls()
	}
}
async function fetchEpcs(event) {
	event.preventDefault()
	if (state.sampling || state.sending || state.restoring) return
	const moNo = $('mo').value.trim(),
		sizeNumcode = $('size-numcode').value.trim(),
		limit = Number($('limit').value)
	if (!state.mos.includes(moNo) || !Number.isSafeInteger(limit) || limit < 1) {
		message('scan-message', 'Chọn MO trong danh sách và nhập limit là số nguyên dương.', 'error')
		return
	}
	if (sizeNumcode && !selectedOrder()?.sizes.includes(sizeNumcode)) {
		message('scan-message', 'Size phải thuộc danh sách của MO đã chọn.', 'error')
		return
	}
	invalidateSample()
	const version = state.version
	state.sampling = true
	message('scan-message')
	renderEpcs()
	syncControls()
	try {
		const result = await api('sample', {
			flow: state.flow,
			moNo,
			limit,
			...(sizeNumcode ? { sizeNumcode } : {}),
			stockStatus: state.stockStatus[state.flow],
			...($('factory-style').value ? { factoryShoesStyle: $('factory-style').value } : {}),
			...($('color-sn').value ? { colorSn: $('color-sn').value } : {})
		})
		if (version !== state.version) return
		if (!Array.isArray(result.items))
			throw new Error('Phiên bản devtool đang chạy đã cũ. Hãy khởi động lại devtool và tải lại trang.')
		state.sample = result
		if (!result.actual) message('scan-message', 'Không tìm thấy EPC phù hợp với điều kiện đã chọn.')
	} catch (error) {
		if (version === state.version) message('scan-message', failure(error), 'error')
	} finally {
		if (version === state.version) {
			state.sampling = false
			renderEpcs()
			syncControls()
		}
	}
}
async function send() {
	if (!state.sample?.epcs.length || state.sending || state.restoring) return
	state.sending = true
	syncControls()
	message('scan-message', 'Đang gửi đúng danh sách EPC đang hiển thị...')
	try {
		const result = await api('send', {
			flow: state.sample.flow,
			moNo: state.sample.moNo,
			deviceKey: state.device[state.flow],
			epcs: [...state.sample.epcs]
		})
		message(
			'scan-message',
			`API đã tiếp nhận ${state.sample.actual} EPC (HTTP ${result.upstreamStatus}). Chưa xác nhận hoàn tất nhập/xuất kho.`,
			'success'
		)
		$('send-response').textContent = JSON.stringify(result.response, null, 2)
		$('send-details').classList.remove('hidden')
	} catch (error) {
		message('scan-message', failure(error), 'error')
		if (error.response !== undefined) {
			$('send-response').textContent = JSON.stringify(error.response, null, 2)
			$('send-details').classList.remove('hidden')
		}
	} finally {
		state.sending = false
		syncControls()
	}
}
function txMOs(tx) {
	return Array.isArray(tx.changes) ? [...new Set(tx.changes.map((item) => item.mo_no))].join(', ') : tx.mo_no || ''
}
function txQuantity(tx) {
	const ledgers = Array.isArray(tx.changes) ? tx.changes.map((item) => item.size_ledger) : [tx.changes]
	return ledgers
		.flatMap((ledger) => Object.values(ledger))
		.reduce(
			(sum, qty) =>
				sum +
				['stocked_in_qty', 'total_return_tx', 'total_recall_tx', 'shipped_out_qty'].reduce(
					(total, key) => total + (qty[key] || 0),
					0
				),
			0
		)
}
function renderTransactions() {
	$('redis-key').textContent = `transactions:${state.resetFlow}`
	for (const button of document.querySelectorAll('[data-reset-flow]')) {
		button.classList.toggle('selected', button.dataset.resetFlow === state.resetFlow)
		button.setAttribute('aria-selected', String(button.dataset.resetFlow === state.resetFlow))
	}
	const query = $('tx-search').value.trim().toLowerCase()
	const filtered = state.rows.filter((tx) => `${tx.id} ${txMOs(tx)} ${tx.po || ''}`.toLowerCase().includes(query))
	state.txPage = Math.min(state.txPage, Math.max(0, Math.ceil(filtered.length / TX_PAGE_SIZE) - 1))
	const start = state.txPage * TX_PAGE_SIZE
	const rows = document.createDocumentFragment()
	for (const tx of filtered.slice(start, start + TX_PAGE_SIZE)) {
		const row = document.createElement('tr')
		const id = cell(row, tx.id, 'mono')
		const date = document.createElement('p')
		date.className = 'muted small'
		date.textContent = tx.tx_at
		id.append(date)
		const mo = cell(row, txMOs(tx), 'mono')
		if (tx.po) {
			const po = document.createElement('p')
			po.className = 'muted'
			po.textContent = tx.po
			mo.append(po)
		}
		cell(row, tx.tx_type, 'small')
		cell(row, txQuantity(tx))
		const status = document.createElement('span')
		status.className = 'status'
		status.textContent = tx.voided ? 'Đã reset' : 'Chưa kiểm tra'
		cell(row, '').append(status)
		const button = document.createElement('button')
		button.textContent = tx.voided ? 'Đã hoàn tác' : 'Kiểm tra & reset'
		button.className = tx.voided ? '' : 'danger'
		button.disabled = tx.voided || state.restoring || state.previewing
		if (!tx.voided) {
			button.dataset.inspect = tx.id
			button.addEventListener('click', () => inspect(tx.id))
		}
		cell(row, '').append(button)
		rows.append(row)
	}
	$('tx-rows').replaceChildren(rows)
	$('tx-count').textContent = `${state.rows.length} transaction`
	$('tx-empty').classList.toggle('hidden', filtered.length > 0)
	$('tx-empty').querySelector('strong').textContent = state.loadingTx
		? 'Đang tải transaction...'
		: query
			? 'Không có kết quả phù hợp'
			: 'Chưa có transaction'
	$('tx-range').textContent = filtered.length
		? `${start + 1}–${Math.min(start + TX_PAGE_SIZE, filtered.length)} / ${filtered.length}`
		: ''
	$('tx-prev').disabled = start === 0
	$('tx-next').disabled = start + TX_PAGE_SIZE >= filtered.length
}
async function loadTransactions(preserveMessage = false) {
	const version = ++state.txVersion
	state.preview = null
	state.rows = []
	state.loadingTx = true
	state.previewing = false
	if (!preserveMessage) message('reset-message')
	renderTransactions()
	syncControls()
	try {
		const result = await api('transactions', { flow: state.resetFlow })
		if (version !== state.txVersion) return
		state.rows = result.rows
		if (result.issues.length) message('reset-message', result.issues.join('\n'), 'error')
	} catch (error) {
		if (version === state.txVersion) message('reset-message', failure(error), 'error')
	} finally {
		if (version === state.txVersion) {
			state.loadingTx = false
			renderTransactions()
			syncControls()
		}
	}
}
async function inspect(id) {
	if (state.previewing || state.restoring || state.sending) return
	const version = ++state.txVersion
	state.previewing = true
	state.preview = null
	syncControls()
	message('reset-message', `Đang kiểm tra ${id}...`)
	try {
		const preview = await api('restore/preview', { flow: state.resetFlow, id })
		if (version !== state.txVersion) return
		state.preview = preview
		message('reset-message')
		$('restore-id').textContent = preview.id
		$('restore-context').textContent =
			`${preview.epcCount} EPC · ${preview.database}\nRedis theo .env server · MSSQL test 10.30.0.18`
		$('snapshot-summary').textContent = JSON.stringify(preview.snapshotSummary, null, 2)
		$('persisted-summary').textContent = JSON.stringify(preview.persistedSummary, null, 2)
		message(
			'restore-message',
			preview.reversible
				? 'Snapshot khớp dữ liệu hiện tại. Xác nhận bên dưới để hoàn tác.'
				: preview.issues.join('\n'),
			preview.reversible ? '' : 'error'
		)
		$('restore-dialog').showModal()
	} catch (error) {
		if (version === state.txVersion) message('reset-message', failure(error), 'error')
	} finally {
		if (version === state.txVersion) {
			state.previewing = false
			syncControls()
		}
	}
}
async function restore() {
	if (!state.preview?.reversible || state.restoring || state.sending) return
	const preview = state.preview
	invalidateSample()
	state.restoring = true
	syncControls()
	message('restore-message', 'Đang hoàn tác. Vui lòng không đóng devtool.')
	try {
		const result = await api('restore/execute', {
			flow: preview.flow,
			id: preview.id,
			fingerprint: preview.fingerprint
		})
		const text = `Đã hoàn tác ${result.epcCount} EPC · ${result.id}.\nCác bước: ${result.completed.join(' → ')}.`
		message('restore-message', text, 'success')
		message('reset-message', text, 'success')
		state.rows = state.rows.map((tx) => (tx.id === result.id ? { ...tx, voided: true } : tx))
		renderTransactions()
	} catch (error) {
		const text = `${preview.id}\n${failure(error)}`
		message('restore-message', text, 'error')
		message('reset-message', text, 'error')
	} finally {
		state.preview = null
		state.restoring = false
		syncControls()
	}
}
function showPage(page) {
	if (state.sending || state.restoring) return
	if (state.page === 'scan' && page !== 'scan') invalidateSample()
	state.page = page
	state.txVersion++
	state.previewing = false
	for (const name of ['scan', 'reset']) $('page-' + name).classList.toggle('hidden', name !== page)
	for (const button of document.querySelectorAll('[data-page]')) {
		button.classList.toggle('active', button.dataset.page === page)
		if (button.dataset.page === page) button.setAttribute('aria-current', 'page')
		else button.removeAttribute('aria-current')
	}
	$('breadcrumb').textContent = page === 'scan' ? 'Quét EPC' : 'Reset dữ liệu'
	if (page === 'reset') loadTransactions()
}
function openSettings() {
	$('api-url').value = state.settings.apiBaseUrl
	$('database').value = state.settings.database
	message('settings-error')
	$('settings-dialog').showModal()
}
function validateSettings(input) {
	const database = input.database.trim()
	if (!database || new TextEncoder().encode(database).length > 63 || /[\/\\."$*<>:|?\s\0]/.test(database))
		throw new Error('Tên database không hợp lệ (tối đa 63 bytes, không khoảng trắng hoặc ký tự đặc biệt).')
	const url = new URL(input.apiBaseUrl.trim())
	if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
		throw new Error('API phải dùng HTTP(S), không kèm tài khoản, query hoặc fragment.')
	return { database, apiBaseUrl: url.toString().replace(/\/+$/, '') }
}
function saveSettings(event) {
	event.preventDefault()
	try {
		const settings = validateSettings({ apiBaseUrl: $('api-url').value, database: $('database').value })
		localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
		state.settings = settings
		state.txVersion++
		state.preview = null
		state.rows = []
		$('settings-dialog').close()
		renderContext()
		renderTransactions()
		message('scan-message')
		message('reset-message')
		loadMos()
		if (state.page === 'reset') loadTransactions()
	} catch (error) {
		message('settings-error', `Không lưu được settings: ${error.message}`, 'error')
	}
}
document.querySelectorAll('[data-page]').forEach((el) => el.addEventListener('click', () => showPage(el.dataset.page)))
document.querySelectorAll('[data-flow]').forEach((el) =>
	el.addEventListener('click', () => {
		state.flow = el.dataset.flow
		renderContext()
		message('scan-message')
		loadMos()
	})
)
document.querySelectorAll('[data-reset-flow]').forEach((el) =>
	el.addEventListener('click', () => {
		state.resetFlow = el.dataset.resetFlow
		state.txPage = 0
		$('tx-search').value = ''
		loadTransactions()
	})
)
document.querySelectorAll('[data-close]').forEach((el) =>
	el.addEventListener('click', () => {
		if (!state.restoring) $(el.dataset.close).close()
	})
)
$('restore-dialog').addEventListener('cancel', (event) => {
	if (state.restoring) event.preventDefault()
})
$('device').addEventListener('change', () => {
	state.device[state.flow] = $('device').value
	renderContext()
})
$('mo').addEventListener('input', () => {
	invalidateSample()
	message('scan-message')
	const order = selectedOrder()
	if (order) {
		$('factory-style').value = order.style
		$('size-numcode').value = ''
	}
	updateOrderFilters(order?.color)
})
$('size-numcode').addEventListener('input', () => {
	invalidateSample()
	message('scan-message')
})
document.querySelectorAll('[data-status]').forEach((el) =>
	el.addEventListener('change', () => {
		if (el.checked) setStockStatus(el.value)
	})
)
$('factory-style').addEventListener('change', () => {
	invalidateSample()
	message('scan-message')
	updateOrderFilters()
})
$('color-sn').addEventListener('change', () => {
	invalidateSample()
	message('scan-message')
	updateOrderFilters()
})
$('limit').addEventListener('input', () => {
	invalidateSample()
	message('scan-message')
})
$('scan-form').addEventListener('submit', fetchEpcs)
$('send').addEventListener('click', send)
$('open-settings').addEventListener('click', openSettings)
$('settings-form').addEventListener('submit', saveSettings)
$('refresh-tx').addEventListener('click', () => loadTransactions())
$('confirm-restore').addEventListener('click', restore)
$('tx-search').addEventListener('input', () => {
	state.txPage = 0
	renderTransactions()
})
$('epc-prev').addEventListener('click', () => {
	state.samplePage--
	renderEpcs()
})
$('epc-next').addEventListener('click', () => {
	state.samplePage++
	renderEpcs()
})
$('tx-prev').addEventListener('click', () => {
	state.txPage--
	renderTransactions()
})
$('tx-next').addEventListener('click', () => {
	state.txPage++
	renderTransactions()
})

async function start() {
	syncControls()
	const response = await fetch('/devtool/bootstrap')
	if (!response.ok) throw new Error(`Không khởi tạo được devtool (HTTP ${response.status}).`)
	const metadata = await response.json()
	state.token = metadata.token
	state.devices = metadata.devices
	state.settings = metadata.defaults
	try {
		const saved = localStorage.getItem(STORAGE_KEY)
		if (saved) state.settings = validateSettings(JSON.parse(saved))
	} catch {
		message(
			'global-message',
			'Không đọc được settings đã lưu. Đang dùng cấu hình mặc định; mở Settings để lưu lại.',
			'error'
		)
	}
	renderContext()
	syncControls()
	await loadMos()
}
start().catch((error) => message('global-message', failure(error), 'error'))
