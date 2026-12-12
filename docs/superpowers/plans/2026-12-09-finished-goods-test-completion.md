# Finished-goods Test Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nạp và đối chiếu dữ liệu test cô lập, sau đó kiểm thử integration, E2E và tải cho các luồng finished-goods, với bằng chứng và giới hạn rõ ràng.

**Architecture:** Giữ Docker test hiện có; tách bộ nạp SQL, bộ nạp Mongo và full-app test harness thành các thành phần có kiểm tra đích ghi trước khi thực thi. Đối chiếu nguồn và đích sau mỗi lần nạp; chỉ khởi động ứng dụng đầy đủ khi mọi kết nối, worker và tác vụ khởi động đã được kiểm soát.

**Tech Stack:** NestJS, TypeScript, Jest/SWC, MSSQL, MongoDB replica set, Redis, BullMQ, Docker; dùng dependency hiện có.

**Spec:** [README finished-goods](../../../src/modules/finished-goods/README.md), đặc biệt mục 3–8 và 11; thiết kế đã trao đổi tại `C:\Users\Administrator\.copilot\session-state\292620e3-e32e-4f97-9b5e-a7a00b6847b0\files\finished-goods-design.txt`; các quyết định và bằng chứng tại `C:\Users\Administrator\.copilot\session-state\292620e3-e32e-4f97-9b5e-a7a00b6847b0\files\finished-goods-progress.md`.

## Tiến độ tại lần xác minh gần nhất, 09-12-2026

| Phần | Trạng thái | Bằng chứng / giới hạn |
|---|---|---|
| Docker test | Một phần | Replica set, Redis, CDC probe và runner cô lập từng được kiểm tra; guard chưa chứng minh toàn bộ bootstrap ứng dụng an toàn. Cần xác minh lại trước mỗi thao tác ghi. |
| SQL export | Preflight hoàn tất | 20 JSONL, 1.716.343 dòng khớp manifest; 7 bảng đã kiểm tra giá trị với metadata schema test. Không chứng minh nguồn là một snapshot nhất quán. |
| Nạp SQL | Chưa hoàn tất | Có lõi đọc JSONL và sinh batch SQL; thiếu adapter, điều phối và nạp dữ liệu thật. `dv_rfidreader` đã được tạo trong SQL test; test với dòng giả đã rollback. |
| Mongo | Mới đối chiếu offline | 531.364 EPC Mongo được chọn đều có match SQL; 555.178 match SQL/Mongo khớp thuộc tính đã kiểm tra. Chưa nạp hoặc đối chiếu sau nạp. |
| Tem trắng, integration, E2E | Chưa hoàn tất | Đã thống nhất phương án sao lưu, tạm xóa một số match trong DB test và hoàn tác toàn bộ thay đổi sau test; chưa thực hiện. 49 test repository từng pass trong runner không phải full-flow E2E. |
| Stress | Chưa chạy | Có generator xe/tem giả được unit test; chưa có lần chạy 15 phút qua full app. |
| Kiểm tra mới nhất | Một phần | 22 unit test importer/guard và một test SQL giả được chọn đã pass; lint phạm vi sửa đổi và `pnpm typecheck` pass. Chưa chạy `pnpm lint` hoặc toàn bộ `pnpm test`. |

Không suy ra phần trăm hoàn thành từ số lượng test. Các kết quả trên là kết quả tại thời điểm chạy, không thay thế việc xác minh lại trước khi ghi.

### Bổ sung: đo importer SQL ở quy mô bảng lớn

- Preflight kiểm tra manifest và checksum của 20 JSONL (1.716.343 dòng). Đối chiếu nguồn offline với metadata SQL test: cả 8 bảng đích hiện có đều tương thích. SQL reconciliation báo riêng số dòng đích ngoài tập nguồn.
- Benchmark chạy trong SQL test với **1.063.001 dòng giả** và các bảng tạm theo phiên. Bảng đích tạm dùng bố cục index đã review, không thêm index `keyid`. Staging 42,848 giây, merge/đối chiếu 65,224 giây, chạy lại 38,671 giây với **0 dòng chèn**, và rollback 12,744 giây với **0 dòng đích còn lại**. `tempdb` log đã dùng khoảng 3.665 MiB ngay sau merge.
- Đây là phép đo SQL trên dữ liệu giả và bảng tạm, không tính đọc JSONL qua Node, mạng driver hay transaction log của bảng đích thật. Chưa dùng để duyệt nạp export. Kiểm kê test thấy thiếu `syscloud_vn_test` và 12/20 bảng cần nạp (kể cả `ts_dept`); chưa xác minh khả năng tăng log và rollback trên đích thật.

## Global Constraints

- Không đọc `.env`, `.env.production`, credentials hay connection string thật; không log hoặc đưa bản ghi thật vào repository/báo cáo.
- Chỉ ghi/xóa trong Docker test đã xác minh; database ứng dụng kết thúc `_test`. Không kết nối DB dev/staging/production; không gọi dịch vụ thật.
- Docker daemon local, container, volume, network namespace, endpoint và database phải được kiểm tra fail-closed trước ghi; guard hiện tại là kiểm tra tại một thời điểm, không chứng minh an toàn trước thay đổi đồng thời trên máy dùng chung.
- Không `DROP`, `dropDatabase`, `TRUNCATE`, `FLUSHDB`, `FLUSHALL` hoặc xóa hàng loạt; cleanup theo định danh chính xác. Ngoại lệ đã được anh đề xuất: tạm xóa một số bản ghi match được chọn trong Docker test cho ca tem trắng, sau khi sao lưu và có cơ chế khôi phục toàn bộ tác động của test.
- Đã được duyệt tạo **bảng/index còn thiếu** theo schema cung cấp trong Docker test. Ngoài phạm vi tem trắng và hoàn tác toàn bộ tác động được anh xác nhận ở Task 5, nếu phải sửa schema hoặc dữ liệu đang có thì hỏi riêng trước khi làm.
- Không thay dependency, Docker/Compose, CI, tunnel, event hay response công khai khi chưa hỏi; không commit hoặc ghi đè thay đổi có sẵn.
- Khi test phát hiện lỗi production hoặc yêu cầu thay đổi production, báo bằng chứng và xin duyệt riêng; không nới assertion. Nếu nghiệp vụ hoặc tài liệu mâu thuẫn, hỏi trước khi chốt kỳ vọng.
- Test nghiệp vụ theo BR trong README; xác minh response, dữ liệu và tác dụng phụ; có ca quyền, dữ liệu sai, lặp và truy cập chéo khi áp dụng. Không `.skip`, `.only`, sleep cố định hoặc snapshot toàn response.
- Sau khi điều kiện an toàn cho phép, chạy `pnpm lint`, `pnpm typecheck`, `pnpm test`; không tự chạy `pnpm lint` khi `--fix` có thể sửa thay đổi ngoài phạm vi. Báo rõ lệnh không thể chạy và nguyên nhân.

## Review Focus

1. Endpoint/DB hoặc container thay đổi trước ghi: Task 1 và 4 phải từ chối, không gọi connector/ghi.
2. Export thiếu marker hoàn tất, thay đổi checksum hoặc key trùng: Task 2 phải dừng và rollback bảng đang nạp.
3. Dữ liệu đích đã tồn tại khác nguồn: Task 2 và 3 phải báo xung đột, không ghi đè.
4. EPC không khớp ở đầu/cuối batch hoặc sai thiết bị: Task 6 phải từ chối nguyên batch, không tạo ghi một phần.
5. HTTP thành công nhưng Redis/job/CDC chưa hoàn tất hoặc lỗi: Task 4, 6 và 7 phải kiểm tra riêng trạng thái bất đồng bộ, không kết luận từ HTTP.

## Phân rã và phụ thuộc

Các chặng độc lập về sản phẩm bàn giao nhưng phụ thuộc an toàn và dữ liệu: **1 → 2 và 3 → 4 → 5 → 6 → 7**. Task 2 và 3 chỉ có thể chạy song song sau Task 1 nếu không dùng chung tài nguyên ghi và guard cho phép. Không chạy full app hay stress trước Task 4–5.

## Quyết định nghiệp vụ đã xác nhận

- PO trong match có thể là pre-order; PO trước xuất có thể null. Khi xuất, MO phải khớp PO packing về hình thể, màu, size; MO không nhất thiết nằm trong danh sách packing.
- Đổi MO phải cập nhật MO ở match. Rollback xuất trả EPC về `status=scanning`, `previous_status=instock`, PO null.
- Giữ tham chiếu PO thiếu master và báo dữ liệu thiếu; không tự tạo PO thật.
- EPC Unknown được phối theo thiết bị, MO, size và số lượng; kiểm tra hạn mức theo size. Ví dụ đặt 100, đã nhập 80 thì không phối 30.
- Tem trắng: chọn một số EPC từ dữ liệu đã nạp vào test, sao lưu bản ghi trong `finished_goods_epcs_match` sang collection tạm, xóa đúng các bản ghi đó và quét nhập. Sau khi kết thúc phải hoàn tác **mọi dữ liệu test đã thay đổi**, không chỉ match; không đụng nguồn backup hoặc môi trường thật.
- **Cần xác nhận trước test liên quan:** thiết kế đã trao đổi ghi tem trắng ở quét xuất vẫn hiển thị để người dùng xóa; README mục 5.1 ghi EPC chưa nhập không hiển thị ở màn hình quét xuất. Không tự chọn một trong hai hoặc sửa assertion cho đến khi anh xác nhận.

---

### Task 1: Hoàn thiện guard cho các bộ nạp

**Files:**
- Modify: `test/finished-goods/support/isolated-network.ts`, `test/finished-goods/support/isolated-runtime.ts`
- Test: `test/finished-goods/support/isolated-network.spec.ts`, `test/finished-goods/support/isolated-runtime.spec.ts`

**Interfaces:**
- Consumes: `validateIsolatedNetwork(containers: IsolatedContainers): void`, `assertIsolatedRuntime(): void`.
- Produces: guard dùng lại hai hàm trên, cộng kiểm tra endpoint và danh tính database tại connector trước bất kỳ lệnh ghi nào.

- [ ] Viết test từ chối namespace/volume chia sẻ, container không đúng project, endpoint hoặc tên database sai; assert connector và write chưa được gọi.
- [ ] Chạy `pnpm exec jest --runInBand --runTestsByPath test\finished-goods\support\isolated-network.spec.ts test\finished-goods\support\isolated-runtime.spec.ts`; xác nhận test mới RED vì đường kiểm tra còn thiếu.
- [ ] Bổ sung kiểm tra tối thiểu cho importer, không thay guard test khác hoặc sửa Compose. Xác minh lại guard ngay trước các lệnh ghi và ghi rõ giới hạn race trên máy dùng chung.
- [ ] Chạy lại hai suite: PASS; kiểm tra runner chỉ có loopback, không route ra ngoài và ba node replica test sẵn sàng.

### Task 2: Nạp và đối chiếu MSSQL

**Files:**
- Modify: `test/finished-goods/support/sql-jsonl-import.ts`, `test/finished-goods/support/sql-jsonl-import.spec.ts`
- Create: `test/finished-goods/support/sql-jsonl-mssql.ts`, `test/finished-goods/support/sql-jsonl-mssql.integration.spec.ts`, `test/finished-goods/support/run-isolated-sql-import.ts`
- Read: `src/databases/migrations/sql/` và export được người dùng cung cấp; không sửa file nguồn.

**Interfaces:**
- Consumes: `inspectExport(directory)`, `readJsonl(file, expectedHash)`, `importTableRows(table, columns, rows, transaction)` và guard Task 1.
- Produces: `connectTestSql(database: 'finished_goods_test' | 'wuerp_vnrd_test' | 'syscloud_vn_test'): Promise<ConnectionPool>` trong runner đã guard; `runSqlImport(directory: string): Promise<SqlImportReport>` với số đọc/chèn/khớp/xung đột theo bảng, không chứa bản ghi.
- Mapping cố định: `DV_DATA_LAKE → finished_goods_test`, `wuerp_vnrd → wuerp_vnrd_test`, `syscloud_vn → syscloud_vn_test`.

- [ ] Viết test adapter với SQL test thật và fixture giả: insert thành công, chạy lại không đổi dữ liệu, xung đột khác chữ hoa/thường bị từ chối, key trùng và checksum đổi giữa lúc đọc làm rollback; bảng trống được xử lý rõ ràng.
- [ ] Trong shell của runner đã guard, chạy `node "$(node -p "require.resolve('jest/bin/jest')")" --runInBand --testPathPattern=sql-jsonl-mssql.integration.spec.ts`; xác nhận RED do adapter chưa tồn tại.
- [ ] Implement adapter transaction tham số hóa và orchestrator: kiểm tra toàn bộ manifest trước ghi; lấy metadata cột, identity, default, khóa/index từ đích; chỉ tạo bảng/index thiếu theo schema đã review. Không tự sửa schema/data tồn tại; nếu không tương thích, dừng và báo.
- [ ] Kiểm tra dung lượng/log cho bảng lớn; không tải toàn bộ JSONL vào RAM. Nếu log không đủ hoặc transaction không thể rollback an toàn, dừng thay vì tự đổi chiến lược có nguy cơ ghi dở.
- [ ] Chạy lại test giả: PASS. Nạp export thật vào ba DB test sau guard; đối chiếu từng key và tất cả cột được export, báo riêng số dòng đích ngoài tập nguồn; kiểm tra chạy lại/idempotency mà không xóa dữ liệu. Báo sai lệch bằng số lượng, không in dòng.

### Task 3: Nạp và đối chiếu MongoDB

**Files:**
- Create: `test/finished-goods/support/mongo-backup-import.ts`, `test/finished-goods/support/mongo-backup-import.spec.ts`, `test/finished-goods/support/mongo-backup-import.integration.spec.ts`
- Read: backup local trong `.backup/mongodb/` và selection 100 MO đã thống nhất; không sửa nguồn.

**Interfaces:**
- Consumes: guard Task 1, selection MO/PO đã cung cấp, backup BSON local.
- Produces: `importSelectedMongoBackup(selection: MongoSelection): Promise<MongoImportReport>` chạy trong môi trường test đã guard; report có số nguồn/đích/thiếu/xung đột theo collection, không chứa bản ghi.

- [ ] Viết test backup giả: chỉ chọn phạm vi đã duyệt; giữ BSON/ObjectId, quan hệ và index cần thiết; dữ liệu trùng nhưng khác nội dung dừng không ghi đè; PO thiếu master được giữ và báo; đích sai bị chặn trước ghi.
- [ ] Chạy `pnpm exec jest --runInBand --runTestsByPath test\finished-goods\support\mongo-backup-import.spec.ts`; xác nhận RED do importer chưa tồn tại.
- [ ] Implement đọc streaming/chọn lọc và nạp vào `warehouse_test`; không restore toàn bộ hay xóa collection. Nếu metadata/index đã tồn tại không tương thích, dừng và xin ý kiến trước khi sửa.
- [ ] Chạy unit và integration với backup giả trong runner: PASS. Nạp backup thật theo phạm vi đã duyệt, đối chiếu từng collection, khóa, thuộc tính liên quan MO/style/màu/size và quan hệ sau nạp; báo số thiếu và giới hạn snapshot.

### Task 4: Full-app bootstrap và fixture cô lập

**Files:**
- Modify: `test/finished-goods/support/test-environment.ts`, `test/finished-goods/support/test-environment.spec.ts`
- Create: `test/finished-goods/support/app-factory.ts`, `test/finished-goods/support/fixture-factory.ts`, `test/finished-goods/support/fixture-factory.spec.ts`, `test/finished-goods/support/eventually.ts`, `test/finished-goods/app-smoke.e2e-spec.ts`
- Review: `src/app.module.ts`, các kết nối, startup hooks, workers và SQL cross-database liên quan.

**Interfaces:**
- Consumes: guard Task 1, đích và báo cáo Task 2–3.
- Produces: `createTestApp(): Promise<NestFastifyApplication>` sau guard; `createFinishedGoodsFixtures(runId: string): Promise<FinishedGoodsFixture>` và cleanup chỉ theo runId; `eventually<T>(probe, predicate, timeoutMs): Promise<T>`.

- [ ] Viết test sai một trong bốn named SQL connection, Mongo secondary, Redis, đường SQL cross-database hoặc dịch vụ ngoài: app phải dừng trước connector/worker/write; test cleanup không chạm dữ liệu ngoài runId.
- [ ] Chạy test guard/fixture mới và xác nhận RED. Kiểm tra các suite cũ trước khi chạy: không có cleanup phá hủy hoặc kết nối không được guard.
- [ ] Implement app factory với guard thật, replica set/Redis/MSSQL thật và mock chỉ dịch vụ ngoài; kiểm tra mọi startup hook, scheduler, CDC và queue. Nếu không chứng minh được một đích ghi, dừng và báo chính xác thành phần.
- [ ] Chạy test guard/fixture và, trong shell của runner, `node "$(node -p "require.resolve('jest/bin/jest')")" --config "$(node -p "require('node:path').join('test','jest-e2e.json')")" --runInBand --testPathPattern=app-smoke.e2e-spec.ts`: PASS; kiểm tra 401, 403, endpoint công khai áp dụng đúng và đóng app/worker.

### Task 5: Sao lưu, phục hồi và fixture tem trắng

**Files:**
- Modify: `test/finished-goods/support/fixture-factory.ts`, `test/finished-goods/support/fixture-factory.spec.ts`
- Create: `test/finished-goods/support/blank-epc-fixture.ts`, `test/finished-goods/support/blank-epc-fixture.integration.spec.ts`
- Read: `src/modules/finished-goods/README.md`

**Interfaces:**
- Consumes: `createFinishedGoodsFixtures(runId)` từ Task 4.
- Produces: fixture có `runId` riêng và danh sách EPC chọn từ dữ liệu đã nạp trong Docker test; collection sao lưu có thể phục hồi độc lập sau crash; báo cáo số bản ghi sao lưu/khôi phục/xung đột, không chứa EPC thật.

- [ ] Viết test bằng dữ liệu giả: sao lưu giữ nguyên BSON và `_id`, chỉ xóa match được chọn; scan nhập tạo thuộc tính Unknown; sau các thay đổi giả, khôi phục toàn bộ dữ liệu liên quan và so sánh với ảnh trước test.
- [ ] Viết test lỗi giữa sao lưu/xóa, crash trước cleanup, chạy phục hồi lại, dữ liệu bị thay đổi ngoài run và job chưa xử lý xong: không mất backup, không ghi đè thay đổi không xác minh được, báo lỗi và dừng.
- [ ] Chạy test fixture trong runner đã guard, xác nhận RED; implement sao lưu và phục hồi có nhật ký `runId` bền vững. Trước khi xóa, kiểm tra đích test và chỉ chọn EPC có bản ghi match; lưu bản gốc đầy đủ và danh sách định danh bị tác động, không in dữ liệu.
- [ ] Trước test đầy đủ, xác định và sao lưu các bản ghi có sẵn có thể bị test thay đổi, gồm EPC vận hành, match, MO/PO/ledger/audit/outbox và dữ liệu SQL/Redis liên quan; định danh riêng mọi bản ghi/job/key do run tạo. Nếu không thể xác định hoặc phục hồi an toàn một tác động, dừng trước test và báo.
- [ ] Sau test hoặc lỗi, chờ các job/CDC liên quan hoàn tất và kiểm soát worker để không ghi đè dữ liệu sau phục hồi; phục hồi có điều kiện theo ảnh sau test, chỉ xóa dữ liệu do run tạo. Kiểm tra cả sự kiện phát sinh do chính việc phục hồi. Giữ backup và báo xung đột nếu không chứng minh được quyền sở hữu hoặc trạng thái đã thay đổi ngoài dự kiến.
- [ ] Kiểm tra bản gốc match và mọi dữ liệu được sao lưu đã khớp trước test; xác minh không còn job/key/bản ghi do run tạo có thể gây tác động. Không xóa backup nếu phục hồi chưa được xác minh. Chạy lại test fixture: PASS.
- [ ] Trình anh ma trận các ca happy path, biên, lỗi, quyền, lặp, đồng thời và đồng bộ cho Task 6; nêu mâu thuẫn hiển thị tem trắng khi xuất ở trên. **Chờ duyệt và làm rõ trước khi viết test nghiệp vụ.**

### Task 6: Integration và E2E nghiệp vụ

**Files:**
- Create: `test/finished-goods/stock-lifecycle.e2e-spec.ts`, `test/finished-goods/exchange-match.e2e-spec.ts`, `test/finished-goods/history-rollback.e2e-spec.ts`, `test/finished-goods/csv-import.e2e-spec.ts`, `test/finished-goods/realtime.e2e-spec.ts`
- Modify nếu cần: các suite repository dưới `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/` và README khi quy tắc/API/event thay đổi đã được duyệt.

**Interfaces:**
- Consumes: app factory, fixture và `eventually` Task 4–5; rule và ma trận đã được anh duyệt.
- Produces: các suite độc lập theo BR, báo pass/fail và bằng chứng response, Mongo, MSSQL, Redis, event/job liên quan.

- [ ] Viết test `BR-01`: size đặt 60/40, nhập 50/50 bị từ chối và EPC/MO/ledger/outbox không đổi; hai yêu cầu tranh slot cuối có tối đa một giao dịch thành công.
- [ ] Viết test `BR-02`, `BR-06`: xuất chưa nhập và vượt PO/size bị từ chối; xuất hợp lệ không mở lại hạn mức nhập; test PO/MO khớp sản phẩm theo quyết định đã xác nhận.
- [ ] Viết test vòng đời nhập → thu hồi → nhập lại → xuất và rollback xuất; assert status, previous_status, PO, ledger, lịch sử và tác dụng phụ ở từng bước.
- [ ] Viết test `BR-03`, `BR-04`: đổi MO đúng/sai hình thể, màu, size, bù trừ ledger và cập nhật match; lỗi giữa batch không ghi một phần. Kiểm tra Mongo và job/MSSQL riêng.
- [ ] Viết test tem trắng Unknown, phối đủ/thiếu/vượt hạn mức, sai thiết bị, EPC không khớp đầu và cuối batch; assert EPC, match và đồng bộ. Viết ca CSV theo quy tắc được xác nhận, kể cả 24 ký tự, tiền tố, device/station và hành vi quét xuất sau khi làm rõ.
- [ ] Viết test rollback/outbox khi abort, Redis lỗi/retry, duplicate/void; test xóa/khôi phục scan, SSE/WebSocket và dịch vụ ngoài qua mock theo ma trận đã duyệt. Chỉ poll đọc theo điều kiện có timeout.
- [ ] Chạy các suite được chọn qua runner; ghi từng lệnh và pass/fail/không áp dụng. Nếu phát hiện lỗi, giữ assertion, báo nguyên nhân và xin duyệt sửa production riêng trước khi tiếp tục.

### Task 7: Stress và báo cáo bằng chứng

**Files:**
- Modify: `test/finished-goods/stress/four-stations.ts`, `test/finished-goods/stress/four-stations.spec.ts`
- Create: `test/finished-goods/stress/run-four-stations.ts`
- Report: lưu báo cáo đã loại dữ liệu nhạy cảm trong session workspace, không đưa dữ liệu thật vào repository.

**Interfaces:**
- Consumes: `createCart(stationId, cartId)`, `sampleCart(cart, seed)`, app và guard Task 4, dữ liệu giả Task 5.
- Produces: `runStress(durationMs: 900000, stations: 4): Promise<StressReport>`; report gồm số xe/EPC/request, lỗi/429, p50/p95/p99, backlog/job, toàn vẹn và tài nguyên nếu đo được.

- [ ] Viết test với clock/HTTP giả: bốn trạm không trùng EPC, mỗi xe 240 EPC, mỗi giây/trạm gửi 220–230 EPC của xe đó, chỉ chuyển xe khi backend ghi nhận đủ 240; sai môi trường dừng trước request.
- [ ] Chạy `pnpm exec jest --runInBand --runTestsByPath test\finished-goods\stress\four-stations.spec.ts`; xác nhận RED, implement runner và chạy lại: PASS.
- [ ] Sau khi Task 1–6 đạt điều kiện, chạy 15 phút qua HTTP thật trong Docker test. Không tắt guard/rate limit; theo dõi DB và worker, không chỉ HTTP.
- [ ] Báo request, xe, EPC, 429/error, độ trễ, thời gian đủ xe, backlog, worker, CPU/memory nếu đo được, mất/trùng EPC, môi trường và phần mock. Không tự đặt ngưỡng độ trễ pass/fail; chỉ báo chỉ số và nguyên nhân đã xác minh.
- [ ] Chạy kiểm tra cuối an toàn: các suite liên quan, `pnpm typecheck`, và `pnpm lint`/`pnpm test` khi đã xác minh không ảnh hưởng dữ liệu hoặc thay đổi khác; ghi rõ mọi lệnh không chạy, fail hoặc không áp dụng.

## Self-review và điều kiện bàn giao

- Bao phủ: nạp/đối chiếu SQL và Mongo, tem trắng, guard full app, nghiệp vụ, ngoại lệ, đồng thời, rollback, đồng bộ và stress đều có task riêng.
- Không coi preflight, enqueue, HTTP 201 hoặc test bị loại khỏi lần chạy là bằng chứng hoàn tất luồng.
- Bàn giao bảng từng yêu cầu → test → kết quả → bằng chứng → giới hạn; không khẳng định production chịu tải từ kết quả Docker local.
- Nếu điểm mâu thuẫn CSV xuất hoặc ca nghiệp vụ khác chưa được anh xác nhận, đánh dấu phần đó blocked; không suy đoán.
