import { assertIsolatedRuntime } from '../support/isolated-runtime'
import { createCart, runStress, runTagFor, sampleCart } from './four-stations'
import { FOUR_STATIONS_OPTIONS, REAL_RUN_PRECONDITIONS, runFourStations } from './run-four-stations'

jest.mock('../support/isolated-runtime', () => ({ assertIsolatedRuntime: jest.fn() }))

const RUN_ID = 'stress-run-0001'
const TAG = runTagFor(RUN_ID)
const opts = (durationMs: number) => ({ durationMs, stations: 4 as const, runId: RUN_ID })

describe('synthetic four-station carts', () => {
	it('creates 240 distinct valid EPCs deterministically for each station and cart', () => {
		const first = createCart(1, 0)
		const second = createCart(1, 0)

		expect(first).toHaveLength(240)
		expect(new Set(first).size).toBe(240)
		expect(first).toEqual(second)
		expect(first.every((epc) => /^3034(?!29)[0-9A-F]{20}$/.test(epc))).toBe(true)
	})

	describe('four-station stress simulation', () => {
		function fakeDependencies() {
			let now = 0
			const submissions: { stationId: number; cartId: number; epcs: readonly string[]; at: number }[] = []
			const recorded = new Map<number, Set<string>>()
			const rows = new Map<string, number>()
			return {
				submissions,
				recorded,
				rows,
				guard: jest.fn(),
				integrity: {
					countByPrefix: jest.fn(
						async (prefixes: readonly string[]) =>
							new Map([...rows].filter(([epc]) => prefixes.some((prefix) => epc.startsWith(prefix))))
					),
					backlog: jest.fn(async () => ({ pendingJobs: 0, failedJobs: 0 }))
				},
				clock: {
					now: () => now,
					waitUntil: async (target: number) => {
						await new Promise<void>((resolve) => setImmediate(resolve))
						now = Math.max(now, target)
					}
				},
				http: {
					submit: jest.fn<Promise<{ status: number }>, [number, number, readonly string[], AbortSignal?]>(
						async (stationId, cartId, epcs) => {
							submissions.push({ stationId, cartId, epcs, at: now })
							const entries = recorded.get(stationId) ?? new Set<string>()
							epcs.forEach((epc) => {
								entries.add(epc)
								rows.set(epc, 1)
							})
							recorded.set(stationId, entries)
							return { status: 202 }
						}
					),
					recordedEpcs: jest.fn<Promise<string[]>, [number, number, AbortSignal?]>(async (stationId) => [
						...(recorded.get(stationId) ?? [])
					])
				}
			}
		}

		beforeEach(() => jest.resetAllMocks())

		it('sends one sample per station each second and advances only after all cart EPCs are recorded', async () => {
			const deps = fakeDependencies()
			const report = await runStress(opts(3000), deps)

			expect(deps.submissions).toHaveLength(12)
			for (const stationId of [1, 2, 3, 4]) {
				const requests = deps.submissions.filter((request) => request.stationId === stationId)
				expect(requests.map((request) => request.at)).toEqual([0, 1000, 2000])
				expect(requests[0].cartId).toBe(0)
				const recorded = new Set<string>()
				for (const request of requests) {
					expect(request.epcs.length).toBeGreaterThanOrEqual(220)
					expect(request.epcs.length).toBeLessThanOrEqual(230)
					expect(new Set(request.epcs).size).toBe(request.epcs.length)
					expect(request.epcs.every((epc) => createCart(stationId, request.cartId, TAG).includes(epc))).toBe(true)
					if (request.cartId === 1) expect(recorded.size).toBe(240)
					if (request.cartId === 0) request.epcs.forEach((epc) => recorded.add(epc))
				}
			}
			expect(new Set([1, 2, 3, 4].flatMap((stationId) => createCart(stationId, 0, TAG))).size).toBe(960)
			expect(report.requests).toBe(12)
			expect(report.cartsCompleted).toBeGreaterThan(0)
		})

		it('does not advance on an HTTP success or an unrelated set of 240 EPCs', async () => {
			const deps = fakeDependencies()
			deps.http.recordedEpcs.mockImplementation(async () => createCart(4, 99, TAG))
			const report = await runStress(opts(2000), deps)
			expect(deps.submissions.every(({ cartId }) => cartId === 0)).toBe(true)
			expect(report.cartsCompleted).toBe(0)
		})

		it('does not advance when the backend records 239 expected EPCs and one foreign EPC', async () => {
			const deps = fakeDependencies()
			deps.http.recordedEpcs.mockImplementation(async (stationId) => [
				...createCart(stationId, 0, TAG).slice(0, 239),
				createCart(stationId, 1, TAG)[0]
			])

			const report = await runStress(opts(2000), deps)

			expect(deps.submissions.every(({ cartId }) => cartId === 0)).toBe(true)
			expect(report.cartsCompleted).toBe(0)
		})

		it('does not advance while the backend has recorded fewer than 240 EPCs of the cart', async () => {
			const deps = fakeDependencies()
			deps.http.recordedEpcs.mockImplementation(async (stationId) => createCart(stationId, 0, TAG).slice(0, 239))

			const report = await runStress(opts(5000), deps)

			expect(deps.submissions).toHaveLength(20)
			expect(deps.submissions.every(({ cartId }) => cartId === 0)).toBe(true)
			expect(report.cartsCompleted).toBe(0)
			expect(report.cartCompletionMs).toEqual([])
		})

		it('measures each cart from its first request rather than the previous cart completion', async () => {
			const deps = fakeDependencies()
			const probes = new Map<string, number>()
			deps.http.recordedEpcs.mockImplementation(async (stationId, cartId) => {
				const key = `${stationId}:${cartId}`
				const count = (probes.get(key) ?? 0) + 1
				probes.set(key, count)
				return count >= 2 ? createCart(stationId, cartId, TAG) : []
			})

			const report = await runStress(opts(4000), deps)

			expect(report.cartsCompleted).toBe(8)
			expect(report.cartCompletionMs).toEqual(Array(8).fill(1000))
		})

		it('keeps sending each second while submissions and recording probes are slow', async () => {
			jest.useFakeTimers({ now: 0 })
			try {
				const requests: { stationId: number; cartId: number; at: number; epcs: readonly string[] }[] = []
				const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
				const reportPromise = runStress(opts(4000), {
					guard: () => undefined,
					clock: { now: () => Date.now(), waitUntil: (time) => delay(Math.max(0, time - Date.now())) },
					http: {
						submit: async (stationId, cartId, epcs) => {
							requests.push({ stationId, cartId, epcs, at: Date.now() })
							await delay(1500)
							return { status: 202 }
						},
						recordedEpcs: async () => {
							await delay(2200)
							return []
						}
					}
				})
				await jest.advanceTimersByTimeAsync(8000)
				const report = await reportPromise

				for (const stationId of [1, 2, 3, 4]) {
					const stationRequests = requests.filter((request) => request.stationId === stationId)
					expect(stationRequests.map(({ at }) => at)).toEqual([0, 1000, 2000, 3000])
					expect(stationRequests.every(({ cartId }) => cartId === 0)).toBe(true)
					expect(stationRequests.every(({ epcs }) => epcs.length >= 220 && epcs.length <= 230)).toBe(true)
				}
				expect(report.requests).toBe(16)
				expect(report.cartsCompleted).toBe(0)
			} finally {
				jest.useRealTimers()
			}
		})

		it('only changes carts after a slow recording probe confirms the exact cart', async () => {
			jest.useFakeTimers({ now: 0 })
			try {
				const requests: { cartId: number; at: number }[] = []
				const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
				const reportPromise = runStress(opts(4000), {
					guard: () => undefined,
					clock: { now: () => Date.now(), waitUntil: (time) => delay(Math.max(0, time - Date.now())) },
					http: {
						submit: async (stationId, cartId) => {
							if (stationId === 1) requests.push({ cartId, at: Date.now() })
							await delay(1500)
							return { status: 202 }
						},
						recordedEpcs: async (stationId, cartId) => {
							await delay(2200)
							return createCart(stationId, cartId, TAG)
						}
					}
				})
				await jest.advanceTimersByTimeAsync(8000)
				const report = await reportPromise

				expect(requests).toEqual([
					{ cartId: 0, at: 0 },
					{ cartId: 0, at: 1000 },
					{ cartId: 0, at: 2000 },
					{ cartId: 1, at: 3000 }
				])
				expect(report.cartsCompleted).toBeGreaterThanOrEqual(4)
			} finally {
				jest.useRealTimers()
			}
		})

		it('reports missed station samples when slow requests reach the in-flight limit', async () => {
			jest.useFakeTimers({ now: 0 })
			try {
				const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
				const reportPromise = runStress(opts(6000), {
					guard: () => undefined,
					clock: { now: () => Date.now(), waitUntil: (time) => delay(Math.max(0, time - Date.now())) },
					http: {
						submit: async () => {
							await delay(6000)
							return { status: 202 }
						},
						recordedEpcs: async () => []
					}
				})
				await jest.advanceTimersByTimeAsync(12000)
				const report = await reportPromise

				expect(report.requests).toBe(16)
				expect(report.missedSamplesByStation).toEqual({ 1: 2, 2: 2, 3: 2, 4: 2 })
				expect(report.missedSamples).toBe(8)
			} finally {
				jest.useRealTimers()
			}
		})

		it('reports separate submit and probe limits when a slow probe overlaps four submissions', async () => {
			jest.useFakeTimers({ now: 0 })
			try {
				const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
				const active = new Map<number, { submit: number; probe: number; maxTotal: number }>()
				const state = (stationId: number) => {
					const current = active.get(stationId) ?? { submit: 0, probe: 0, maxTotal: 0 }
					active.set(stationId, current)
					return current
				}
				const reportPromise = runStress(opts(6000), {
					guard: () => undefined,
					clock: { now: () => Date.now(), waitUntil: (time) => delay(Math.max(0, time - Date.now())) },
					http: {
						submit: async (stationId) => {
							const current = state(stationId)
							current.submit += 1
							current.maxTotal = Math.max(current.maxTotal, current.submit + current.probe)
							await delay(6000)
							current.submit -= 1
							return { status: 202 }
						},
						recordedEpcs: async (stationId) => {
							const current = state(stationId)
							current.probe += 1
							current.maxTotal = Math.max(current.maxTotal, current.submit + current.probe)
							await delay(6000)
							current.probe -= 1
							return []
						}
					}
				})
				await jest.advanceTimersByTimeAsync(12000)
				const report = await reportPromise

				for (const stationId of [1, 2, 3, 4]) expect(state(stationId).maxTotal).toBe(5)
				expect(report.submitConcurrencyLimitPerStation).toBe(4)
				expect(report.probeConcurrencyLimitPerStation).toBe(1)
				expect(report.totalConcurrencyLimitPerStation).toBe(5)
				expect(report.missedSamplesByStation).toEqual({ 1: 2, 2: 2, 3: 2, 4: 2 })
			} finally {
				jest.useRealTimers()
			}
		})

		it('counts HTTP errors and rate limits without interpreting them as recorded EPCs', async () => {
			const deps = fakeDependencies()
			deps.http.submit.mockImplementation(async (stationId) => {
				if (stationId === 1) return { status: 429 }
				if (stationId === 2) throw new Error('network error')
				if (stationId === 3) return { status: 500 }
				return { status: 202 }
			})
			const report = await runStress(opts(1000), deps)
			const sentBy = (stationId: number) =>
				deps.http.submit.mock.calls
					.filter(([id]) => id === stationId)
					.reduce((sum, [, , epcs]) => sum + epcs.length, 0)

			expect(report.requests).toBe(4)
			expect(report.rateLimited).toBe(1)
			expect(report.rateLimitedEpcs).toBe(sentBy(1))
			expect(report.errors).toBe(2)
			expect(report.cartsCompleted).toBe(0)
			expect(report.integrity).toMatchObject({
				status: 'mismatch',
				lostEpcs: sentBy(4),
				unconfirmedAfterRateLimit: sentBy(1),
				unconfirmedAfterError: sentBy(2) + sentBy(3)
			})
		})

		it('retries a cart after 429 on the next cadence and does not count rate-limited EPCs as lost', async () => {
			const deps = fakeDependencies()
			const defaultSubmit = deps.http.submit.getMockImplementation()
			let limited = false
			deps.http.submit.mockImplementation(async (stationId, cartId, epcs) => {
				if (stationId === 1 && !limited) {
					limited = true
					return { status: 429 }
				}
				return defaultSubmit(stationId, cartId, epcs)
			})

			const report = await runStress(opts(3000), deps)

			const stationOne = deps.http.submit.mock.calls.filter(([id]) => id === 1)
			expect(stationOne.length).toBe(3)
			expect(stationOne.slice(0, 2).every(([, cartId]) => cartId === 0)).toBe(true)
			expect(report.rateLimited).toBe(1)
			expect(report.rateLimitedEpcs).toBe(stationOne[0][2].length)
			expect(report.errors).toBe(0)
			expect(report.integrity).toMatchObject({
				status: 'verified',
				lostEpcs: 0,
				duplicateEpcs: 0,
				unexpectedEpcs: 0,
				unconfirmedAfterRateLimit: stationOne[0][2].filter((epc) => !deps.rows.has(epc)).length
			})
		})

		it('reports lost, duplicated and unexpected EPCs from the backend integrity probe', async () => {
			const deps = fakeDependencies()
			deps.integrity.countByPrefix.mockImplementation(async () => {
				const [lost, duplicated] = [...deps.rows.keys()]
				const result = new Map(deps.rows)
				result.delete(lost)
				result.set(duplicated, 2)
				result.set(createCart(1, 999, TAG)[0], 1)
				return result
			})

			const report = await runStress(opts(2000), deps)

			expect(report.integrity).toMatchObject({
				status: 'mismatch',
				lostEpcs: 1,
				duplicateEpcs: 1,
				unexpectedEpcs: 1
			})
			expect(report.integrity.recordedEpcs).toBe(deps.rows.size)
			expect(report.integrity.expectedEpcs).toBe(deps.rows.size)
			expect(deps.integrity.countByPrefix).toHaveBeenCalledWith(
				[1, 2, 3, 4].map((stationId) => createCart(stationId, 0, TAG)[0].slice(0, 13))
			)
		})

		it('marks integrity inconclusive with a timed-out drain when backend jobs never finish', async () => {
			const deps = fakeDependencies()
			deps.integrity.backlog.mockResolvedValue({ pendingJobs: 3, failedJobs: 1 })

			const report = await runStress({ ...opts(1000), drainTimeoutMs: 5000, backlogPollMs: 1000 }, deps)

			expect(report.backlog).toEqual({ pendingJobs: 3, failedJobs: 1 })
			expect(report.backlogDrain).toMatchObject({ status: 'timed-out', elapsedMs: 5000, polls: 6 })
			expect(report.integrity.status).toBe('inconclusive')
		})

		it('polls the backlog until jobs drain and only then verifies integrity', async () => {
			const deps = fakeDependencies()
			const counted: number[] = []
			deps.integrity.backlog
				.mockResolvedValueOnce({ pendingJobs: 3, failedJobs: 0 })
				.mockResolvedValueOnce({ pendingJobs: 3, failedJobs: 0 })
				.mockResolvedValue({ pendingJobs: 0, failedJobs: 0 })
			const countByPrefix = deps.integrity.countByPrefix.getMockImplementation()
			deps.integrity.countByPrefix.mockImplementation(async (prefixes) => {
				counted.push(deps.integrity.backlog.mock.calls.length)
				return countByPrefix(prefixes)
			})

			const report = await runStress({ ...opts(1000), drainTimeoutMs: 5000, backlogPollMs: 1000 }, deps)

			expect(counted).toEqual([3])
			expect(report.backlog).toEqual({ pendingJobs: 0, failedJobs: 0 })
			expect(report.backlogDrain).toMatchObject({ status: 'drained', elapsedMs: 2000, polls: 3 })
			expect(report.integrity.status).toBe('verified')
		})

		it('returns a partial report after abort even when HTTP requests never settle', async () => {
			const deps = fakeDependencies()
			const controller = new AbortController()
			const signals: (AbortSignal | undefined)[] = []
			deps.http.submit.mockImplementation((stationId, _cartId, _epcs, signal) => {
				signals.push(signal)
				if (stationId === 4) controller.abort()
				return new Promise<{ status: number }>(() => undefined)
			})

			const report = await runStress(
				{ ...opts(10_000), drainTimeoutMs: 5000 },
				{ ...deps, signal: controller.signal }
			)

			expect(report).toMatchObject({
				status: 'partial',
				stopReason: 'aborted',
				requests: 4,
				accepted: 0,
				errors: 4,
				unfinishedRequests: 4
			})
			expect(signals).toHaveLength(4)
			expect(signals.every((signal) => signal?.aborted)).toBe(true)
		})

		it('reports unmeasured backend and resources explicitly instead of guessing', async () => {
			const deps = { ...fakeDependencies(), integrity: undefined }

			const report = await runStress(opts(1000), deps)

			expect(report.integrity).toMatchObject({ status: 'unverified', lostEpcs: null, duplicateEpcs: null })
			expect(report.backlog).toBe('không đo')
			expect(report.resources).toEqual({ cpuPercent: 'không đo', memoryPeakBytes: 'không đo' })
			expect(report.latencyThresholds).toBe('không đặt')
		})

		it('reports measured resources when a sampler is provided', async () => {
			const deps = fakeDependencies()
			const start = jest.fn()
			const report = await runStress(opts(1000), {
				...deps,
				resources: { start, stop: async () => ({ cpuPercent: 37.5 }) }
			})

			expect(start).toHaveBeenCalledTimes(1)
			expect(report.resources).toEqual({ cpuPercent: 37.5, memoryPeakBytes: 'không đo' })
		})

		it('produces a report without any EPC string', async () => {
			const deps = fakeDependencies()
			const report = await runStress(opts(3000), deps)
			const serialized = JSON.stringify(report)

			expect(report.epcsSent).toBeGreaterThan(0)
			expect(serialized).not.toMatch(/[0-9A-F]{24}/i)
			expect(deps.submissions.flatMap(({ epcs }) => epcs).some((epc) => serialized.includes(epc))).toBe(false)
		})

		it('stops before any HTTP request and returns a partial report when the environment guard rejects', async () => {
			const deps = fakeDependencies()
			deps.guard.mockImplementation(() => {
				throw new Error('unsafe environment Server=secret')
			})

			const report = await runStress(opts(1000), deps)

			expect(report).toMatchObject({ status: 'partial', stopReason: 'guard-rejected', requests: 0 })
			expect(JSON.stringify(report)).not.toContain('secret')
			expect(deps.http.submit).not.toHaveBeenCalled()
			expect(deps.http.recordedEpcs).not.toHaveBeenCalled()
			expect(deps.integrity.countByPrefix).not.toHaveBeenCalled()
			expect(deps.integrity.backlog).not.toHaveBeenCalled()
		})

		it('checks the guard again before recording probes and stops when the environment changes', async () => {
			const deps = fakeDependencies()
			deps.guard
				.mockImplementationOnce(() => undefined)
				.mockImplementation(() => {
					throw new Error('environment changed')
				})

			const report = await runStress(opts(3000), deps)

			expect(report).toMatchObject({ status: 'partial', stopReason: 'guard-rejected', requests: 1 })
			expect(deps.http.submit).toHaveBeenCalledTimes(1)
			expect(deps.http.recordedEpcs).not.toHaveBeenCalled()
			expect(deps.integrity.countByPrefix).not.toHaveBeenCalled()
		})

		it('stops sending after abort and still returns a partial report with collected metrics', async () => {
			const deps = fakeDependencies()
			const controller = new AbortController()
			const defaultSubmit = deps.http.submit.getMockImplementation()
			deps.http.submit.mockImplementation(async (stationId, cartId, epcs) => {
				if (stationId === 4) controller.abort()
				return defaultSubmit(stationId, cartId, epcs)
			})

			const report = await runStress(opts(10_000), { ...deps, signal: controller.signal })

			expect(report).toMatchObject({ status: 'partial', stopReason: 'aborted', requests: 4, accepted: 4 })
			expect(deps.http.submit).toHaveBeenCalledTimes(4)
			expect(report.latencyMs.p50).not.toBeNull()
			expect(report.integrity.status).toBe('verified')
		})

		it('returns a partial report without leaking the error message when the run fails unexpectedly', async () => {
			const deps = fakeDependencies()
			const waitUntil = deps.clock.waitUntil
			deps.clock.waitUntil = async (target) => {
				if (target >= 3000) throw new Error('clock broke Password=secret')
				return waitUntil(target)
			}

			const report = await runStress(opts(5000), deps)

			expect(report).toMatchObject({ status: 'partial', stopReason: 'error', requests: 8 })
			expect(JSON.stringify(report)).not.toContain('secret')
		})

		it('rejects a run id that cannot tag synthetic EPCs before any request', async () => {
			const deps = fakeDependencies()
			await expect(runStress({ ...opts(1000), runId: 'bad id' }, deps)).rejects.toThrow(RangeError)
			expect(deps.guard).not.toHaveBeenCalled()
			expect(deps.http.submit).not.toHaveBeenCalled()
		})
	})

	describe('guarded 15-minute runner', () => {
		const environment = { databaseName: 'finished_goods_test', appBaseUrl: 'http://127.0.0.1:3001' }
		const mocked = ['clock', 'http']

		function runnerDependencies() {
			let now = 0
			const rows = new Map<string, number>()
			const order: string[] = []
			return {
				rows,
				order,
				runId: RUN_ID,
				environment,
				mocked,
				guard: jest.fn(() => {
					order.push('guard')
				}),
				clock: {
					now: () => now,
					waitUntil: async (target: number) => {
						await new Promise<void>((resolve) => setImmediate(resolve))
						now = Math.max(now, target)
					}
				},
				http: {
					submit: jest.fn(async (_stationId: number, _cartId: number, epcs: readonly string[]) => {
						order.push('submit')
						epcs.forEach((epc) => rows.set(epc, 1))
						return { status: 202 }
					}),
					recordedEpcs: jest.fn(async (stationId: number, cartId: number) =>
						createCart(stationId, cartId, TAG).filter((epc) => rows.has(epc))
					)
				},
				integrity: {
					countByPrefix: jest.fn(async (prefixes: readonly string[]) => {
						order.push('countByPrefix')
						return new Map([...rows].filter(([epc]) => prefixes.some((prefix) => epc.startsWith(prefix))))
					}),
					backlog: jest.fn(async () => ({ pendingJobs: 0, failedJobs: 0 }))
				}
			}
		}

		beforeEach(() => {
			jest.resetAllMocks()
			jest.mocked(assertIsolatedRuntime).mockImplementation(() => undefined)
		})

		it('runs exactly 900000 ms with four stations after the runtime, target and fresh-data checks', async () => {
			const deps = runnerDependencies()
			jest.mocked(assertIsolatedRuntime).mockImplementation(() => {
				deps.order.push('runtime')
			})

			const report = await runFourStations(deps)

			expect(FOUR_STATIONS_OPTIONS).toEqual({ durationMs: 900_000, stations: 4 })
			expect(deps.order.slice(0, 3)).toEqual(['runtime', 'guard', 'countByPrefix'])
			expect(deps.order[3]).toBe('runtime')
			expect(report).toMatchObject({
				status: 'complete',
				stopReason: null,
				durationMs: 900_000,
				stations: 4,
				requests: 3600,
				runId: RUN_ID,
				environment,
				mocked
			})
			expect(report.cartsCompleted).toBeGreaterThan(0)
			expect(report.integrity.status).toBe('verified')
			expect(REAL_RUN_PRECONDITIONS.length).toBeGreaterThan(0)
		})

		it('rejects before any request when the runtime is not isolated', async () => {
			const deps = runnerDependencies()
			jest.mocked(assertIsolatedRuntime).mockImplementation(() => {
				throw new Error('not isolated')
			})
			await expect(runFourStations(deps)).rejects.toThrow('not isolated')
			expect(deps.guard).not.toHaveBeenCalled()
			expect(deps.integrity.countByPrefix).not.toHaveBeenCalled()
			expect(deps.http.submit).not.toHaveBeenCalled()
			expect(deps.http.recordedEpcs).not.toHaveBeenCalled()
		})

		it('rejects before any request when the target guard fails', async () => {
			const deps = runnerDependencies()
			deps.guard.mockImplementation(() => {
				throw new Error('unsafe target')
			})
			await expect(runFourStations(deps)).rejects.toThrow('unsafe target')
			expect(deps.integrity.countByPrefix).not.toHaveBeenCalled()
			expect(deps.http.submit).not.toHaveBeenCalled()
		})

		it.each([
			['a non-test database', { ...environment, databaseName: 'finished_goods' }],
			['a non-loopback app', { ...environment, appBaseUrl: 'http://10.0.0.5:3001' }],
			['an app URL with credentials', { ...environment, appBaseUrl: 'http://user:pw@127.0.0.1:3001' }]
		])('rejects %s before any guard, probe or request', async (_name, badEnvironment) => {
			const deps = { ...runnerDependencies(), environment: badEnvironment }
			await expect(runFourStations(deps)).rejects.toThrow()
			expect(assertIsolatedRuntime).not.toHaveBeenCalled()
			expect(deps.integrity.countByPrefix).not.toHaveBeenCalled()
			expect(deps.http.submit).not.toHaveBeenCalled()
		})

		it('rejects when records already exist for the run EPC prefixes so old data is never touched', async () => {
			const deps = runnerDependencies()
			deps.rows.set(createCart(2, 0, TAG)[5], 1)
			await expect(runFourStations(deps)).rejects.toThrow(/already/)
			expect(deps.http.submit).not.toHaveBeenCalled()
			expect(deps.http.recordedEpcs).not.toHaveBeenCalled()
		})
	})

	it('derives distinct synthetic EPCs for different run ids', () => {
		const first = createCart(1, 0, runTagFor('stress-run-0001'))
		const second = createCart(1, 0, runTagFor('stress-run-0002'))

		expect(new Set([...first, ...second]).size).toBe(480)
		expect(first.every((epc) => /^3034(?!29)[0-9A-F]{20}$/.test(epc))).toBe(true)
	})

	it('keeps EPCs distinct across all four stations and different carts', () => {
		const carts = [...[1, 2, 3, 4].map((stationId) => createCart(stationId, 17)), createCart(1, 18)]
		const allEpcs = carts.flat()

		expect(allEpcs).toHaveLength(5 * 240)
		expect(new Set(allEpcs).size).toBe(allEpcs.length)
	})

	it('rejects identifiers that cannot be encoded injectively', () => {
		expect(() => createCart(0, 1)).toThrow()
		expect(() => createCart(5, 1)).toThrow()
		expect(() => createCart(1, -1)).toThrow()
		expect(() => createCart(1, Number.MAX_SAFE_INTEGER + 1)).toThrow()
	})

	it('samples a deterministic 220 to 230 unique EPCs from the cart', () => {
		const cart = createCart(4, 99)
		const sampled = sampleCart(cart, 123456)

		expect(sampled.length).toBeGreaterThanOrEqual(220)
		expect(sampled.length).toBeLessThanOrEqual(230)
		expect(new Set(sampled).size).toBe(sampled.length)
		expect(sampled.every((epc) => cart.includes(epc))).toBe(true)
		expect(sampled).toEqual(sampleCart(cart, 123456))
	})

	it('rejects an invalid seed or a cart without enough valid unique EPCs', () => {
		const cart = createCart(2, 7)

		expect(() => sampleCart(cart, -1)).toThrow()
		expect(() => sampleCart(cart.slice(0, 219), 1)).toThrow()
		expect(() => sampleCart([...cart.slice(0, 239), cart[0]], 1)).toThrow()
	})
})
