import { assertIsolatedRuntime } from '../support/isolated-runtime'
import {
	assertRunId,
	runEpcPrefixes,
	runStress,
	type IntegrityProbe,
	type StressDependencies,
	type StressEnvironment,
	type StressReport
} from './four-stations'

export const FOUR_STATIONS_OPTIONS = { durationMs: 900_000, stations: 4 } as const

// Checklist before a real 15-minute run; it is not executed by the unit tests.
export const REAL_RUN_PRECONDITIONS = [
	'Task 1-6 đạt điều kiện; app chạy trong Docker test đã guard, nghe 127.0.0.1:3001 trong namespace của runner.',
	'assertIsolatedRuntime và guard đích (daemon, container, volume, network, endpoint, DB *_test) đều pass ngay trước khi chạy.',
	'Database ứng dụng là bản *_test vừa nạp từ export; không có kết nối dev/staging/production và không gọi dịch vụ thật.',
	'runId mới, duy nhất; countByPrefix theo tiền tố EPC của runId trả rỗng (chỉ dữ liệu giả mới, không chạm dữ liệu cũ).',
	'HTTP adapter gọi đúng API quét nhập; rate limit và guard của app giữ nguyên, không tắt.',
	'IntegrityProbe đọc DB/job thật của Docker test (đếm EPC theo tiền tố runId và backlog job), chỉ đọc, truy vấn tham số hóa.',
	'Có cách đo CPU/memory (vd. docker stats của container app) nếu muốn báo tài nguyên; nếu không, báo cáo ghi "không đo".',
	'Có kế hoạch dọn dữ liệu theo tiền tố EPC của runId, xác định chính xác, không xóa hàng loạt ngoài phạm vi run.',
	'Báo cáo lưu trong session workspace, không đưa vào repository; không chứa EPC hoặc dữ liệu thật.'
] as const

export type FourStationsDependencies = Omit<StressDependencies, 'integrity' | 'environment' | 'mocked'> & {
	runId: string
	integrity: IntegrityProbe
	environment: StressEnvironment
	mocked: readonly string[]
}

function assertEnvironment(environment: StressEnvironment): void {
	if (!/^[a-z0-9_]+_test$/.test(environment.databaseName)) throw new Error('Stress database must be a *_test database')
	let url: URL
	try {
		url = new URL(environment.appBaseUrl)
	} catch {
		throw new Error('Stress app URL is invalid')
	}
	if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password)
		throw new Error('Stress app URL must be http://127.0.0.1 without credentials')
}

export async function runFourStations(deps: FourStationsDependencies): Promise<StressReport> {
	assertRunId(deps.runId)
	assertEnvironment(deps.environment)
	assertIsolatedRuntime()
	await deps.guard()
	const existing = await deps.integrity.countByPrefix(runEpcPrefixes(deps.runId))
	if ([...existing.values()].some((count) => count > 0))
		throw new Error('Synthetic EPCs for this runId already exist; use a new runId')

	return runStress(
		{ ...FOUR_STATIONS_OPTIONS, runId: deps.runId },
		{
			...deps,
			guard: async () => {
				assertIsolatedRuntime()
				await deps.guard()
			}
		}
	)
}
