const CART_SIZE = 240
const MIN_SAMPLE_SIZE = 220
const MAX_SAMPLE_SIZE = 230
const MAX_IN_FLIGHT_SUBMISSIONS_PER_STATION = 4
const MAX_IN_FLIGHT_PROBES_PER_STATION = 1
const MAX_SEED = 0xffff_ffff
const CART_ID_HEX_WIDTH = 8
const MAX_CART_ID = 0xffff_ffff
const RUN_TAG = /^[0-9A-F]{8}$/
const RUN_ID = /^[a-z0-9][a-z0-9-]{7,63}$/
const VALID_SYNTHETIC_EPC = /^3034(?!29)[0-9A-F]{20}$/

export const NOT_MEASURED = 'không đo' as const
type NotMeasured = typeof NOT_MEASURED

// Layout after the 3034 header: station(1) + runTag(8) + cart(8) + index(2) + reserved(1).
export function createCart(stationId: number, cartId: number, runTag = '00000000'): string[] {
	if (!Number.isInteger(stationId) || stationId < 1 || stationId > 4) {
		throw new RangeError('stationId must be an integer from 1 to 4')
	}

	if (!Number.isSafeInteger(cartId) || cartId < 0 || cartId > MAX_CART_ID) {
		throw new RangeError('cartId must be an integer from 0 to 0xFFFFFFFF')
	}

	if (!RUN_TAG.test(runTag)) throw new RangeError('runTag must be 8 uppercase hex digits')

	const encodedCart = cartId.toString(16).toUpperCase().padStart(CART_ID_HEX_WIDTH, '0')

	return Array.from({ length: CART_SIZE }, (_, index) => {
		const encodedIndex = index.toString(16).toUpperCase().padStart(2, '0')
		return `3034${stationId}${runTag}${encodedCart}${encodedIndex}0`
	})
}

export function assertRunId(runId: string): void {
	if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new RangeError('runId must match [a-z0-9-]{8,64}')
}

export function runTagFor(runId: string): string {
	assertRunId(runId)
	let hash = 0x811c_9dc5
	for (const char of runId) hash = Math.imul(hash ^ char.charCodeAt(0), 0x0100_0193) >>> 0
	return hash.toString(16).toUpperCase().padStart(8, '0')
}

export function runEpcPrefixes(runId: string): string[] {
	const runTag = runTagFor(runId)
	return [1, 2, 3, 4].map((stationId) => `3034${stationId}${runTag}`)
}

export function sampleCart(cart: readonly string[], seed: number): string[] {
	if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) {
		throw new RangeError('seed must be an unsigned 32-bit integer')
	}

	if (
		cart.length !== CART_SIZE ||
		cart.some((epc) => !VALID_SYNTHETIC_EPC.test(epc)) ||
		new Set(cart).size !== CART_SIZE
	) {
		throw new TypeError('cart must contain 240 distinct valid synthetic EPCs')
	}

	let state = seed >>> 0
	const nextRandom = (): number => {
		state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
		return state / 0x1_0000_0000
	}
	const sampleSize = MIN_SAMPLE_SIZE + Math.floor(nextRandom() * (MAX_SAMPLE_SIZE - MIN_SAMPLE_SIZE + 1))
	const shuffled = [...cart]

	for (let index = shuffled.length - 1; index > 0; index -= 1) {
		const swapIndex = Math.floor(nextRandom() * (index + 1))
		const current = shuffled[index]
		shuffled[index] = shuffled[swapIndex]
		shuffled[swapIndex] = current
	}

	return shuffled.slice(0, sampleSize)
}

export type StressOptions = {
	durationMs: number
	stations: 4
	runId: string
	drainTimeoutMs?: number
	backlogPollMs?: number
}

const DEFAULT_DRAIN_TIMEOUT_MS = 60_000
const DEFAULT_BACKLOG_POLL_MS = 1000

export type StressEnvironment = { databaseName: string; appBaseUrl: string }

export type IntegrityProbe = {
	// Backend rows (DB/job store) whose EPC starts with one of the prefixes, mapped to their stored row count.
	countByPrefix: (prefixes: readonly string[]) => Promise<ReadonlyMap<string, number>>
	backlog: () => Promise<{ pendingJobs: number; failedJobs: number }>
}

export type ResourceSampler = {
	start: () => void | Promise<void>
	stop: () => Promise<{ cpuPercent?: number; memoryPeakBytes?: number }>
}

export type StressDependencies = {
	guard: () => void | Promise<void>
	clock: { now: () => number; waitUntil: (time: number) => Promise<void> }
	http: {
		submit: (
			stationId: number,
			cartId: number,
			epcs: readonly string[],
			signal?: AbortSignal
		) => Promise<{ status: number }>
		recordedEpcs: (stationId: number, cartId: number, signal?: AbortSignal) => Promise<readonly string[]>
	}
	integrity?: IntegrityProbe
	resources?: ResourceSampler
	signal?: AbortSignal
	environment?: StressEnvironment
	mocked?: readonly string[]
}

type Percentiles = { p50: number | null; p95: number | null; p99: number | null }

export type StressReport = {
	runId: string
	status: 'complete' | 'partial'
	stopReason: null | 'aborted' | 'guard-rejected' | 'error' | 'drain-timeout'
	durationMs: number
	elapsedMs: number
	stations: 4
	requests: number
	probeRequests: number
	accepted: number
	rateLimited: number
	rateLimitedEpcs: number
	errors: number
	probeErrors: number
	epcsSent: number
	uniqueEpcsSent: number
	missedSamples: number
	missedSamplesByStation: Record<number, number>
	submitConcurrencyLimitPerStation: number
	probeConcurrencyLimitPerStation: number
	totalConcurrencyLimitPerStation: number
	cartsCompleted: number
	cartCompletionMs: number[]
	cartCompletionStatsMs: Percentiles & { max: number | null }
	latencyMs: Percentiles
	latencyThresholds: 'không đặt'
	integrity: {
		status: 'unverified' | 'verified' | 'mismatch' | 'inconclusive'
		reason: null | 'no-probe' | 'guard-rejected' | 'probe-error'
		expectedEpcs: number | null
		recordedEpcs: number | null
		lostEpcs: number | null
		duplicateEpcs: number | null
		unexpectedEpcs: number | null
		unconfirmedAfterRateLimit: number | null
		unconfirmedAfterError: number | null
	}
	backlog: NotMeasured | { pendingJobs: number; failedJobs: number }
	backlogDrain: NotMeasured | { status: 'drained' | 'timed-out'; elapsedMs: number; polls: number }
	unfinishedRequests: number
	resources: { cpuPercent: number | NotMeasured; memoryPeakBytes: number | NotMeasured }
	environment: StressEnvironment | 'không khai báo'
	mocked: readonly string[]
}

function percentile(values: number[], rank: number): number | null {
	if (!values.length) return null
	const sorted = [...values].sort((a, b) => a - b)
	return sorted[Math.ceil(sorted.length * rank) - 1]
}

function percentiles(values: number[]): Percentiles {
	return { p50: percentile(values, 0.5), p95: percentile(values, 0.95), p99: percentile(values, 0.99) }
}

const GUARD_REJECTED = Symbol('guard-rejected')

export async function runStress(options: StressOptions, deps: StressDependencies): Promise<StressReport> {
	if (!Number.isSafeInteger(options.durationMs) || options.durationMs <= 0 || options.stations !== 4)
		throw new RangeError('Stress simulation requires four stations and a positive duration')
	for (const value of [options.drainTimeoutMs, options.backlogPollMs])
		if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0))
			throw new RangeError('Drain timeout and backlog poll interval must be positive integers')
	const runTag = runTagFor(options.runId)
	const prefixes = runEpcPrefixes(options.runId)

	let stopReason: StressReport['stopReason'] = null
	const stop = (reason: NonNullable<StressReport['stopReason']>): void => {
		stopReason ??= reason
		requestController.abort()
	}
	const stopped = (): boolean => {
		if (deps.signal?.aborted) stop('aborted')
		return stopReason !== null
	}
	const guard = async (): Promise<void> => {
		try {
			await deps.guard()
		} catch {
			throw GUARD_REJECTED
		}
	}

	const start = deps.clock.now()
	const deadline = start + options.durationMs
	const stations: {
		id: number
		cartId: number
		cart: string[]
		startedAt: number | null
		submissionsInFlight: number
		probing: boolean
	}[] = [1, 2, 3, 4].map((id) => ({
		id,
		cartId: 0,
		cart: createCart(id, 0, runTag),
		startedAt: null,
		submissionsInFlight: 0,
		probing: false
	}))
	const report: StressReport = {
		runId: options.runId,
		status: 'complete',
		stopReason: null,
		durationMs: options.durationMs,
		elapsedMs: 0,
		stations: 4,
		requests: 0,
		probeRequests: 0,
		accepted: 0,
		rateLimited: 0,
		rateLimitedEpcs: 0,
		errors: 0,
		probeErrors: 0,
		epcsSent: 0,
		uniqueEpcsSent: 0,
		missedSamples: 0,
		missedSamplesByStation: { 1: 0, 2: 0, 3: 0, 4: 0 },
		submitConcurrencyLimitPerStation: MAX_IN_FLIGHT_SUBMISSIONS_PER_STATION,
		probeConcurrencyLimitPerStation: MAX_IN_FLIGHT_PROBES_PER_STATION,
		totalConcurrencyLimitPerStation: MAX_IN_FLIGHT_SUBMISSIONS_PER_STATION + MAX_IN_FLIGHT_PROBES_PER_STATION,
		cartsCompleted: 0,
		cartCompletionMs: [],
		cartCompletionStatsMs: { p50: null, p95: null, p99: null, max: null },
		latencyMs: { p50: null, p95: null, p99: null },
		latencyThresholds: 'không đặt',
		integrity: {
			status: 'unverified',
			reason: 'no-probe',
			expectedEpcs: null,
			recordedEpcs: null,
			lostEpcs: null,
			duplicateEpcs: null,
			unexpectedEpcs: null,
			unconfirmedAfterRateLimit: null,
			unconfirmedAfterError: null
		},
		backlog: NOT_MEASURED,
		backlogDrain: NOT_MEASURED,
		unfinishedRequests: 0,
		resources: { cpuPercent: NOT_MEASURED, memoryPeakBytes: NOT_MEASURED },
		environment: deps.environment ? { ...deps.environment } : 'không khai báo',
		mocked: [...(deps.mocked ?? [])]
	}
	const sent = new Set<string>()
	const acceptedEpcs = new Set<string>()
	const rateLimitedEpcs = new Set<string>()
	const erroredEpcs = new Set<string>()
	const latencies: number[] = []
	let tick = 0
	let nextTick = start
	const pending = new Set<Promise<void>>()
	const inFlightSubmissions = new Set<readonly string[]>()
	const requestController = new AbortController()
	let finalized = false
	const abortRequests = (): void => requestController.abort()
	deps.signal?.addEventListener('abort', abortRequests, { once: true })

	function track(work: Promise<void>): void {
		const task = work.catch((error: unknown) => stop(error === GUARD_REJECTED ? 'guard-rejected' : 'error'))
		pending.add(task)
		void task.then(() => pending.delete(task))
	}

	function miss(stationId: number): void {
		report.missedSamples += 1
		report.missedSamplesByStation[stationId] += 1
	}

	let resourcesStarted = false
	if (deps.resources) {
		try {
			await deps.resources.start()
			resourcesStarted = true
		} catch {
			resourcesStarted = false
		}
	}

	try {
		while (nextTick < deadline && !stopped()) {
			await deps.clock.waitUntil(nextTick)
			if (stopped()) break
			const now = deps.clock.now()
			while (nextTick < deadline && (now >= nextTick + 1000 || now >= deadline)) {
				stations.forEach((station) => miss(station.id))
				nextTick += 1000
				tick += 1
			}
			if (nextTick >= deadline) break
			const scheduledAt = nextTick
			for (const station of stations) {
				if (station.submissionsInFlight >= MAX_IN_FLIGHT_SUBMISSIONS_PER_STATION) {
					miss(station.id)
				} else {
					const cartId = station.cartId
					const seed = (Math.imul(tick + 1, 0x9e37_79b9) ^ station.id ^ cartId) >>> 0
					const epcs = sampleCart(station.cart, seed)
					station.submissionsInFlight += 1
					track(
						(async () => {
							try {
								await guard()
								if (stopped()) return
								const requestStart = deps.clock.now()
								if (
									requestStart >= scheduledAt + 1000 ||
									requestStart >= deadline ||
									station.cartId !== cartId
								) {
									miss(station.id)
									return
								}
								station.startedAt ??= requestStart
								report.requests += 1
								report.epcsSent += epcs.length
								epcs.forEach((epc) => sent.add(epc))
								inFlightSubmissions.add(epcs)
								try {
									const { status } = await deps.http.submit(station.id, cartId, epcs, requestController.signal)
									if (finalized) return
									if (status === 429) {
										report.rateLimited += 1
										report.rateLimitedEpcs += epcs.length
										epcs.forEach((epc) => rateLimitedEpcs.add(epc))
									} else if (status >= 200 && status < 300) {
										report.accepted += 1
										epcs.forEach((epc) => acceptedEpcs.add(epc))
									} else {
										report.errors += 1
										epcs.forEach((epc) => erroredEpcs.add(epc))
									}
								} catch {
									if (finalized) return
									report.errors += 1
									epcs.forEach((epc) => erroredEpcs.add(epc))
								} finally {
									if (!finalized) latencies.push(Math.max(0, deps.clock.now() - requestStart))
									inFlightSubmissions.delete(epcs)
								}
							} finally {
								station.submissionsInFlight -= 1
							}
						})()
					)
				}
				if (!station.probing) {
					station.probing = true
					const cartId = station.cartId
					const cart = station.cart
					track(
						(async () => {
							try {
								await guard()
								if (stopped() || station.cartId !== cartId || station.startedAt === null) return
								report.probeRequests += 1
								let recorded: readonly string[]
								try {
									recorded = await deps.http.recordedEpcs(station.id, cartId, requestController.signal)
								} catch {
									if (!finalized) report.probeErrors += 1
									return
								}
								if (finalized) return
								const confirmed = new Set(recorded)
								if (station.cartId === cartId && cart.every((epc) => confirmed.has(epc))) {
									const finishedAt = deps.clock.now()
									report.cartsCompleted += 1
									report.cartCompletionMs.push(finishedAt - (station.startedAt ?? finishedAt))
									station.cartId += 1
									station.cart = createCart(station.id, station.cartId, runTag)
									station.startedAt = null
								}
							} finally {
								station.probing = false
							}
						})()
					)
				}
			}
			tick += 1
			nextTick += 1000
		}
	} catch {
		stop('error')
	}

	const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS
	let settled = false
	const allSettled = Promise.all(pending).then(() => {
		settled = true
	})
	try {
		const drainDeadline = deps.clock.now() + drainTimeoutMs
		// Wait in poll-sized steps so a settled drain leaves at most one short clock waiter behind.
		while (!settled && deps.clock.now() < drainDeadline)
			await Promise.race([
				allSettled,
				deps.clock.waitUntil(
					Math.min(deps.clock.now() + (options.backlogPollMs ?? DEFAULT_BACKLOG_POLL_MS), drainDeadline)
				)
			])
	} catch {
		settled = false
	}
	finalized = true
	deps.signal?.removeEventListener('abort', abortRequests)
	if (!settled && inFlightSubmissions.size) {
		stop('drain-timeout')
		for (const epcs of inFlightSubmissions) {
			report.errors += 1
			report.unfinishedRequests += 1
			epcs.forEach((epc) => erroredEpcs.add(epc))
		}
	}

	try {
		report.elapsedMs = Math.max(0, deps.clock.now() - start)
	} catch {
		report.elapsedMs = 0
	}

	if (resourcesStarted && deps.resources) {
		try {
			const { cpuPercent, memoryPeakBytes } = await deps.resources.stop()
			const measuredOrNot = (value: number | undefined): number | NotMeasured =>
				typeof value === 'number' && Number.isFinite(value) ? value : NOT_MEASURED
			report.resources = {
				cpuPercent: measuredOrNot(cpuPercent),
				memoryPeakBytes: measuredOrNot(memoryPeakBytes)
			}
		} catch {
			report.resources = { cpuPercent: NOT_MEASURED, memoryPeakBytes: NOT_MEASURED }
		}
	}

	if (deps.integrity && stopReason !== 'guard-rejected') {
		try {
			await guard()
			const pollMs = options.backlogPollMs ?? DEFAULT_BACKLOG_POLL_MS
			const drainStartedAt = deps.clock.now()
			const drainDeadline = drainStartedAt + drainTimeoutMs
			let polls = 0
			let backlog: { pendingJobs: number; failedJobs: number }
			for (;;) {
				backlog = await deps.integrity.backlog()
				polls += 1
				const now = deps.clock.now()
				if (backlog.pendingJobs === 0 || now >= drainDeadline) {
					report.backlogDrain = {
						status: backlog.pendingJobs === 0 ? 'drained' : 'timed-out',
						elapsedMs: now - drainStartedAt,
						polls
					}
					break
				}
				await deps.clock.waitUntil(Math.min(now + pollMs, drainDeadline))
				await guard()
			}
			report.backlog = { pendingJobs: backlog.pendingJobs, failedJobs: backlog.failedJobs }
			const recorded = await deps.integrity.countByPrefix(prefixes)
			let recordedEpcs = 0
			let duplicateEpcs = 0
			let unexpectedEpcs = 0
			for (const [epc, count] of recorded) {
				if (count <= 0) continue
				recordedEpcs += 1
				if (count > 1) duplicateEpcs += 1
				if (!sent.has(epc)) unexpectedEpcs += 1
			}
			const isRecorded = (epc: string): boolean => (recorded.get(epc) ?? 0) > 0
			const lostEpcs = [...acceptedEpcs].filter((epc) => !isRecorded(epc)).length
			report.integrity = {
				status:
					backlog.pendingJobs > 0
						? 'inconclusive'
						: lostEpcs || duplicateEpcs || unexpectedEpcs
							? 'mismatch'
							: 'verified',
				reason: null,
				expectedEpcs: acceptedEpcs.size,
				recordedEpcs,
				lostEpcs,
				duplicateEpcs,
				unexpectedEpcs,
				unconfirmedAfterRateLimit: [...rateLimitedEpcs].filter((epc) => !acceptedEpcs.has(epc) && !isRecorded(epc))
					.length,
				unconfirmedAfterError: [...erroredEpcs].filter(
					(epc) => !acceptedEpcs.has(epc) && !rateLimitedEpcs.has(epc) && !isRecorded(epc)
				).length
			}
		} catch (error) {
			report.integrity.reason = error === GUARD_REJECTED ? 'guard-rejected' : 'probe-error'
		}
	} else if (deps.integrity) {
		report.integrity.reason = 'guard-rejected'
	}

	report.stopReason = stopReason
	report.status = stopReason === null ? 'complete' : 'partial'
	report.uniqueEpcsSent = sent.size
	report.latencyMs = percentiles(latencies)
	report.cartCompletionStatsMs = {
		...percentiles(report.cartCompletionMs),
		max: report.cartCompletionMs.length ? Math.max(...report.cartCompletionMs) : null
	}
	return report
}
