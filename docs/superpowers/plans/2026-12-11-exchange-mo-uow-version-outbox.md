# Exchange MO UoW, Version and Outbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Giữ nguyên nghiệp vụ đổi MO và upsert EPC match, đồng thời đưa quyết định nghiệp vụ về domain, chống ghi từ snapshot cũ và đồng bộ MSSQL theo đúng thứ tự.

**Architecture:** Dùng lại hai aggregate hiện có để tính `SwapPlan` từ snapshot. Mongo UoW ghi plan và outbox trong cùng transaction; dispatcher dùng khóa MSSQL theo transaction để ghi từng intent có thể replay. Thứ tự chỉ được cam kết sau khi kiểm chứng các writer tham gia giao thức, không khẳng định exactly-once hay kiểm soát được hệ thống ngoài giao thức.

**Tech Stack:** NestJS, CQRS, Mongoose/MongoDB replica set, TypeORM/MSSQL, Redis CDC registry, Jest; không thêm dependency.

**Spec:** Yêu cầu và quyết định trong hội thoại ngày 10–11/12/2026; `src/modules/finished-goods/README.md`, BR-01, BR-03, BR-04, BR-05 và mục 7.5–7.6. Người dùng chọn UoW, version thật, outbox worker tuần tự; size EPC đã nhập thiếu trong ledger MO đích trả `MismatchingSizeNumberException`.

**Cập nhật 11/12:** CDC match mới gọi `upsertEpcsMatch` để đồng bộ Mongo/reconcile ledger và cập nhật `dv_InvRFIDrecorddet`, `dv_InvRFIDrecorddet_backup_Daily` khi có update. Exchange và upsert tạo `sync_id` mới theo EPC khi đồng bộ MSSQL. Phải kiểm thử cả luồng CDC và tương tác hai chiều với outbox; không coi README cũ là bằng chứng mô tả implementation CDC mới. Người dùng xác nhận hai bảng lịch sử phải theo thay đổi của `dv_rfidmatchmst_cust`, kể cả khi thay đổi có nguồn từ WMS; EPC đã xuất cần bù trừ thêm số lượng xuất; MO thực tế rỗng hoặc null dùng MO gốc; size dạng `08/09` chọn size khớp ledger MO tương ứng.

**Tiến độ chưa hoàn tất:** Đã bổ sung revision cho một số writer MO/EPC/match/audit và test mock; chưa hoàn tất kiểm kê/version toàn bộ writer, CAS hay kiểm chứng `$merge` trên MongoDB thật. Theo duyệt của người dùng, đã sửa pipeline Mongo lồng mảng, CDC fallback MO rỗng và truyền lỗi SQL sau rollback, SQL exchange dùng `EPC_Code` và so sánh MO thực tế để hỗ trợ A→B→A. Bắt đầu domain SwapPlan cho exchange và upsert, gồm delta ledger, audit và kiểm tra hạn mức từ snapshot; handler hiện vẫn dùng đường cũ và snapshot/plan chưa hoàn chỉnh. Domain spec gần nhất pass 26 test; production typecheck pass. Build Rspack production vào thư mục session riêng từng thành công, thay đích copy i18n để không sửa `dist`; chưa chạy `pnpm build` nguyên bản. Docker đã chạy nhưng chưa có project test được cấu hình; người dùng đồng ý hoãn integration test sang phase sau. Chưa hoàn thành SwapPlan, UoW, retry, outbox worker, CDC recovery/checkpoint hay review cuối; không triển khai chỉ dựa vào thay đổi revision một phần.

**Cập nhật tiếp theo:** Đã thêm kế hoạch mutation EPC/match, đọc snapshot primary trong một session, adapter UoW bước đầu ghi CAS/outbox và worker tuần tự bước đầu; các thành phần này chưa đăng ký hoặc nối vào handler, chưa có SQL adapter/CDC recovery và chưa sẵn sàng sử dụng. Test mock gần nhất cho domain, UoW và worker pass 39 test; chưa chứng minh hành vi transaction/lock trên DB thật. Cần xác nhận mâu thuẫn hiện tại ở SQL upsert: khi cập nhật từ MO A sang B, `mo_no` trở thành B nhưng `mo_no_actual` trở thành A, trong khi CDC ưu tiên `mo_no_actual`; SQL cũng không cập nhật size dù Mongo cập nhật size đích.

**Người dùng xác nhận:** Khi upsert match SQL đã tồn tại từ MO A sang B, giữ `mo_no=A`, ghi `mo_no_actual=B` và cập nhật `size_numcode` theo size đích. Đây là sửa hành vi SQL cũ để dữ liệu nhất quán theo quy tắc MO thực tế; không đổi schema hay payload API.

**Tiến độ tiếp theo, chưa hoàn tất:** Đã bổ sung executor retry tối đa ba lần, tạo intent với UUID riêng cho operation/EPC, khai báo revision trong bốn schema, SQL adapter cho worker và test mock; handler vẫn chạy luồng cũ, các thành phần UoW/outbox chưa được đăng ký hoặc kích hoạt. Đã bổ sung cập nhật hai bảng lịch sử trong transaction SQL của các writer exchange/upsert cũ để không phụ thuộc vào CDC echo; insert-only giữ nguyên đường cũ. CDC match đã dùng all-changes theo thứ tự và tra marker không xóa để hỗ trợ replay trong thời gian marker Redis còn sống; đã sửa group CDC gộp nhầm các transaction khác LSN và chặn MO/size CDC không hợp lệ trước khi ghi. Đây **chưa phải CDC recovery an toàn**: marker có TTL và có thể mất, lỗi handler vẫn quarantine rồi tiến checkpoint, xử lý shipped và thứ tự với writer cũ chưa được chứng minh. Không bật UoW/worker hoặc rollout trước khi giải quyết các điều kiện còn thiếu; test mock không xác nhận Mongo transaction, MSSQL session lock hay phục hồi khi process chết.

**Review độc lập và xác nhận tiếp theo:** Với match lưu `08/09` và ledger chỉ khớp `09`, hai bảng lịch sử phải lưu `09` như Mongo. CDC external đã dùng size đã chọn; `SwapPlan` và intent mới cũng giữ size chọn tại snapshot để SQL worker dùng, với test mock. Writer SQL cũ vẫn lấy size trực tiếp từ match nên **chưa đáp ứng** khi match chứa nhiều size. Người dùng đồng ý chuyển handler sang UoW sau khi hoàn thiện các điều kiện an toàn, thay vì cố đọc trạng thái Mongo mới hơn trong worker cũ. Worker mới và handler vẫn chưa được kích hoạt; thứ tự của queue cũ, toàn bộ writer/version và CDC recovery vẫn cần giải quyết trước cutover.

**Điều chỉnh đã được người dùng duyệt:** `SqlServerQueryRunner.connect()` của TypeORM không giữ connection; query ngoài transaction dùng pool, vì vậy khóa session trước đây không bảo đảm cùng connection với SQL write. Worker nay bắt đầu transaction trước, lấy `sp_getapplock` với owner `Transaction` rồi đọc head và ghi SQL trên runner đó. Khóa được giải phóng khi SQL commit, trước Mongo ack; worker khác có thể replay cùng head trong khoảng này. Cần kiểm chứng idempotency, crash window và thứ tự với nhiều worker trên DB test trước khi kích hoạt. Các test mock không chứng minh khóa thật hoặc SQL thật.

**Tiến độ mới:** Executor hỗ trợ lấy dữ liệu ERP bất đồng bộ trong từng lần chuẩn bị lại; UoW phân loại xung đột tạo counter và chặn size không an toàn trong đường dẫn Mongo. Đã chuyển hai cập nhật lịch sử từ CDC sang `FinishedGoodsAuditRepository` trong một transaction SQL. Handler/worker vẫn chưa được kết nối; CDC recovery, toàn bộ writer/version, queue cũ và điều kiện cutover chưa được chứng minh.

**Phát hiện khi review CDC:** hàm SQL CDC không trả `__$command_id`; lượt đọc replay nay chỉ sắp xếp theo các cột có sẵn và xử lý từng bản ghi theo thứ tự, tránh gộp các cập nhật EPC lặp. Size ledger từ truy vấn lean là object; handler hỗ trợ cả object và Map. Người dùng xác nhận CDC INSERT chỉ thêm match nếu chưa tồn tại, không sửa match/EPC đã có hoặc reconcile; CDC UPDATE vẫn cập nhật và reconcile.

**CDC retry bước đầu:** nhánh replayable không tiến checkpoint khi handler lỗi, kiểm tra lock giữa các record và lưu checkpoint bằng thao tác Redis so sánh token nguyên tử; lỗi nếu checkpoint ngoài retention. Review chỉ ra replay cả cửa sổ có thể áp dụng lại prefix đã commit (A→B→C, sau đó retry A→B) và mắc kẹt khi capacity B đã thay đổi; `old_mo_no` cũng có thể bị ghi đè. Chưa có event journal/marker bền hay fencing khi một record chạy quá TTL; không bật cutover hoặc coi retry này là an toàn.

**Người dùng đã duyệt mở rộng outbox để lưu receipt CDC.** Adapter receipt bước đầu dùng `_id` riêng và hai trạng thái `mongo_applied`/`complete`; phần ghi receipt và thao tác Mongo được đặt trong cùng transaction, từ chối transaction ngoài. Service điều phối SQL và trạng thái hoàn tất; watcher chuyển `__$seqval` cho handler. Các thành phần này chưa được đăng ký/nối vào CDC: review chỉ ra retry SQL cũ sau commit có thể ghi đè MO mới hơn. Còn cần định danh event ổn định, ngăn SQL stale write, fencing khi lock hết hạn và test liên hệ giữa các thành phần. Không có migration hoặc index mới trong bước này; receipt chưa có chính sách xóa và không được xóa tùy tiện trước khi xác định retention/replay.

## Global Constraints

- Không đổi API HTTP, payload event công khai, quy tắc nghiệp vụ hoặc thêm dependency.
- Người dùng xác nhận `sync_id` trên DB test có độ dài 50 và UUID tương thích với consumer bên ngoài. Chỉ chạy migration khi đã dừng toàn bộ writer WMS; migration không an toàn để chạy song song với nghiệp vụ.
- Đã đồng ý thêm trường version, collection outbox và worker; **chưa có phê duyệt cụ thể cho index, migration hoặc thay đổi cấu hình triển khai**. Xin duyệt trước các việc đó.
- `AggregateRoot` của `@nestjs/cqrs` được giữ; application không gọi i18n hay ném HTTP exception.
- Repository không quyết định invariant hay ném domain exception. Chỉ chuyển lỗi xung đột có thể xác minh thành `ConcurrencyException`; lỗi khác phải nổi lên.
- Giữ nguyên worktree có thay đổi sẵn. Không commit nếu chưa được yêu cầu. Không đọc `.env` hay truy cập database/dịch vụ thật.
- Test với mock; kiểm tra giao thức transaction/locking bằng integration test **chỉ khi** có database test cô lập, guard xác minh đích và đã được phép; không dùng sleep cố định.
- Đọc `src/modules/finished-goods/TESTING.md`; trình ma trận dưới đây để người dùng duyệt trước khi viết test. Nếu README và nghiệp vụ CDC mới mâu thuẫn hoặc còn thiếu quy tắc, hỏi người dùng trước khi khẳng định kết quả mong đợi; không sửa production chỉ để test pass.
- Không chạy toàn bộ Jest trực tiếp nếu chưa chứng minh mọi suite không kết nối database/dịch vụ thật; không chạy `pnpm lint --fix` trên worktree chung khi chưa đánh giá tác dụng lên file ngoài phạm vi.

## Review Focus

1. Dữ liệu cũ không có version; cập nhật mới nhất hoặc insert đồng thời không được bị ghi đè (Task 1, 3).
2. Hai thay đổi cùng EPC hoặc cùng MO, kể cả stock-in/rollback và ERP sync xen kẽ, phải tính lại từ snapshot mới (Task 1, 3, 4).
3. Worker chết sau SQL commit, mất khóa, chạy nhiều instance hoặc retry A→B→A không được làm sai `mo_no_actual` hay đảo thứ tự (Task 5).
4. EPC đã xuất chuyển cả nhập và xuất; EPC chưa nhập, cùng MO, size chuẩn hóa, MO/size bị thiếu và audit chưa tồn tại giữ kết quả hiện tại (Task 2, 3).
5. Outbox lỗi/poison, CDC marker, queue cũ tồn đọng và writer MSSQL khác phải được xử lý rõ ràng, không bỏ qua intent hay chạy trùng (Task 5, 6).
6. CDC ghi Mongo thành công nhưng SQL thất bại, hoặc marker bị consume trước checkpoint, không được âm thầm mất dữ liệu hay nhân đôi bù trừ ledger (Task 5, 5A).
7. MO/size CDC không tìm thấy, cùng EPC đổi nhiều lần và dữ liệu trùng trong cùng batch không được âm thầm làm hỏng match, audit hoặc ledger (Task 5A).

## Ma trận test bổ sung cần duyệt

| Luồng | Thành công và side effect | Biên/lỗi | Đồng thời/lặp |
| --- | --- | --- | --- |
| Exchange và upsert WMS → SQL | Một `sync_id` mới riêng cho mỗi EPC và mỗi operation; marker đăng ký CDC đúng marker thực sự ghi | Redis/SQL lỗi không báo thành công, intent còn lại | Retry cùng operation giữ marker; operation mới, kể cả A→B→A, dùng marker mới; không ghi đè operation mới |
| CDC insert/update ngoài WMS → Mongo | Ánh xạ `EPC_Code`, MO/size, upsert match/EPC; kiểm tra ledger nguồn/đích và audit theo quy tắc đã xác nhận | Thiếu MO/ledger, size rỗng hoặc không khớp: không ghi sai; báo lỗi/quarantine theo chính sách | Replay cùng CDC event không bù trừ thêm; test đổi MO/size xen stock-in/rollback |
| Match SQL thay đổi → hai bảng lịch sử SQL | Cả hai bảng nhận đúng MO và size sau update từ WMS **hoặc** hệ thống ngoài; insert/delete không thực hiện update lịch sử theo nhánh hiện tại | Một trong hai lệnh SQL lỗi: rollback transaction SQL liên quan và báo lỗi; xử lý checkpoint/quarantine minh bạch | Sau Mongo commit mà SQL lỗi, retry không bù trừ lại ledger; một EPC có nhiều record lịch sử được kiểm tra |
| CDC echo từ WMS | Marker trùng được nhận đúng là echo; không reconcile Mongo hai lần, nhưng hai bảng lịch sử vẫn phải theo match | Redis lỗi hoặc marker hết hạn/đã consume: không mất hoặc phân loại sai một cách im lặng | Crash sau consume marker trước checkpoint; trộn echo và thay đổi ngoài trong cùng poll |
| HTTP và quyền | Không đổi API hiện tại; kiểm tra response theo filter khi test đi qua HTTP | 401/403/IDOR nếu kiểm thử endpoint; N/A đối với test CDC thuần không có user HTTP | N/A đối với CDC thuần |

**Quy tắc đã xác nhận:** MO đích là `mo_no_actual` nếu có giá trị khác rỗng, nếu không dùng `mo_no`. Tách `size_numcode` theo `/`, so sánh với các size trong `size_ledger` của MO đích bằng `SizeNumber`; ví dụ `08/09` với ledger chỉ có `09`–`12` chọn `09`. EPC đã xuất chuyển cả nhập và xuất giữa MO/size nguồn và đích theo BR-05; các trường hợp còn lại giữ nghiệp vụ hiện tại. Riêng record size không khớp ledger, cần thông báo lỗi rõ ràng và không ghi sai; không tự chọn size khác.

**Giới hạn cần xử lý trong kế hoạch kỹ thuật:** watcher hiện lọc echo trước CDC handler, do đó phải cập nhật lịch sử trong chính transaction SQL của worker WMS hoặc cơ chế đáng tin cậy tương đương; không trông chờ handler thấy echo. Quarantine hiện tại không đồng nghĩa retry tự động: test và tài liệu phải cho thấy checkpoint, cơ chế xử lý lại và trạng thái sau lỗi một phần; nếu không có khả năng xử lý lại an toàn thì chặn rollout, không âm thầm bỏ sót.

## File map

- `src/modules/finished-goods/domain/models/mo-exchange-transaction.model.ts` và `upsert-epcs-match-transaction.model.ts`: kiểm tra nghiệp vụ và sinh plan; không tạo aggregate mới.
- `src/modules/finished-goods/domain/models/mo-swap-plan.ts` (mới): kiểu snapshot/plan thuần, không chứa type Mongoose hay TypeORM.
- `src/modules/finished-goods/application/ports/mo-swap-unit-of-work.port.ts` (mới): contract snapshot, commit và lỗi xung đột.
- `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/mo-swap-unit-of-work.repository.ts` (mới): Mongo snapshot, kiểm tra version, áp dụng plan và ghi outbox.
- `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/finished-goods-epc.repository.ts` và `manufacturing-order-exchange-ledger.repository.ts`: bỏ tính toán/guard nghiệp vụ khỏi hai luồng; khảo sát và bảo toàn semantics của CDC và caller third-party, không giả định signature cũ còn tồn tại.
- `src/modules/finished-goods/infrastructure/persistence/mongodb/schemas/mo-sync-outbox.schema.ts` và `repositories/mo-sync-outbox.repository.ts` (mới): intent và sequence Mongo.
- `src/modules/finished-goods/infrastructure/queues/mo-sync-outbox.worker.ts` (mới): dispatcher có khóa độc quyền MSSQL theo session.
- `src/modules/finished-goods/infrastructure/persistence/mssql/repositories/finished-goods-audit.repository.ts` và `sql/upsert-epcs-match.sql.ts`: thực thi một intent idempotent trên cùng SQL connection, không đổi schema MSSQL.
- `src/modules/finished-goods/application/commands/exchange-mo/handlers/exchange-mo-rm.handler.ts`, `application/commands/upsert-epcs-match/upsert-epcs-match.handler.ts`: điều phối snapshot → domain → UoW, retry xung đột.
- `src/modules/finished-goods/application/sagas/index.ts`, `finished-goods.module.ts`: tránh dispatch saga cũ trùng, đăng ký UoW/outbox/worker; vẫn giữ domain event nội bộ.
- `src/modules/finished-goods/infrastructure/cdc/epc-match.cdc.ts`, `src/databases/cdc/services/cdc-watcher.service.ts` và `cdc-echo-registery.service.ts`: CDC mapping, phân loại echo, checkpoint/quarantine; thêm test mock theo Task 5A. Thay đổi cơ chế CDC dùng chung cần review các handler khác.
- Các writer/version và test liệt kê trong Task 1; các spec mới đặt trong `specs` cạnh repository/domain tương ứng.

## Các quyết định triển khai bắt buộc

- Version: trường số `revision`; document không có trường tương đương revision 0. Match legacy bằng `$or: [{ revision: 0 }, { revision: { $exists: false } }]`; document có revision dương match chính xác. Mỗi mutation tương ứng tăng revision nguyên tử một lần trong cùng write, kể cả pipeline update/bulk/soft-delete; không dựa vào `__v`.
- Snapshot chứa EPC được chọn với trạng thái, MO, size và revision; match tương ứng hoặc dấu vắng; MO nguồn/đích với ledger và revision; audit tháng tương ứng hoặc dấu vắng. Đọc Mongo từ primary cùng session snapshot; dữ liệu ERP lấy bên ngoài Mongo transaction, và phải phân biệt giới hạn nhất quán ERP nêu ở Task 6.
- Lưu ý Mongo snapshot isolation không ngăn phantom hay write skew. Mọi document dùng để quyết định phải được CAS/ghi trong transaction; MO đích phải được CAS kể cả delta ròng bằng 0 nếu invariant dựa vào nó. Một insert match/audit đồng thời phải đụng unique key hiện có và khiến transaction retry, không tạo hai bản ghi.
- Mỗi operation có ID và mỗi EPC có marker ổn định, khác giữa hai operation kể cả A→B→A; không dùng `${epc}-${mo}-${size}` làm idempotency key. Kích thước/kiểu marker phải được xác minh bằng metadata từ **database test**, không đoán schema MSSQL.
- Marker thuộc integration intent, không sửa `sync_id` trong payload domain event công khai. SQL adapter dùng marker nội bộ làm `sync_id` cho CDC/idempotency; trước khi triển khai phải xác minh không có consumer ngoài phụ thuộc định dạng `sync_id` hiện tại. Nếu có, dừng để thống nhất tương thích thay vì thay đổi ngầm.
- Marker được tạo một lần cho **mỗi EPC của mỗi operation** trước khi lưu outbox; retry/replay dùng lại cùng marker, operation mới dùng marker mới. Một source duy nhất phải cấp chính xác cùng marker cho registry và SQL: không được để SQL repository tạo lại UUID sau khi consumer đã đăng ký. Không sửa contract event công khai chỉ để mang marker nội bộ.
- Thứ tự: trong Mongo transaction, `$inc` document counter cố định và lưu sequence vào intent; transaction cạnh tranh trên counter phải được retry. Worker xử lý intent pending có sequence nhỏ nhất; không được bỏ qua intent chưa đến thời gian retry. Chỉ nhận sequence đã commit; lưu intent vô thời hạn cho đến khi xác nhận thành công. Nếu counter/outbox vượt giới hạn số chính xác JS, dùng BSON integer phù hợp và test thứ tự, không ép sang `number`.
- Worker bắt đầu transaction MSSQL, giữ `sp_getapplock` transaction-level trên cùng `QueryRunner`, đọc intent nhỏ nhất **sau** khi có khóa, ghi và commit SQL, sau đó xác nhận Mongo. Khóa giải phóng khi SQL transaction kết thúc; worker khác có thể replay cùng intent trước ack nên SQL phải idempotent. Lỗi trước commit không được xác nhận Mongo. Kiểm tra mã trả về của `sp_getapplock`; mọi SQL dùng tham số.
- MSSQL update phải dùng marker của intent để nhận biết đã áp dụng; replay cùng marker không sửa lại `mo_no_actual`, `remark` hoặc tạo thêm CDC event. Trước khi ghi SQL đăng ký marker CDC; registration lỗi thì không ghi. Không coi Redis marker dùng một lần là bằng chứng exactly-once.
- Với thay đổi match do WMS, cập nhật hai bảng lịch sử cùng transaction MSSQL với match trước khi commit; CDC echo không bù trừ Mongo lần nữa. Với thay đổi từ ngoài WMS, CDC phải cập nhật hai bảng lịch sử và Mongo, có replay an toàn khi một phía đã commit. SQL và Mongo không có transaction chung, nên phải ghi rõ cơ chế phục hồi và test crash window; không tuyên bố atomic xuyên hai DB.
- Vì có writer MSSQL khác ngoài hai saga, thứ tự end-to-end chỉ có thể cam kết nếu **mọi writer xung đột tham gia cùng cơ chế ordering**, kể cả job cũ. Không chuyển sang production nếu chưa chứng minh; không tự ý thay đổi thứ tự hay semantics của third-party writer.

---

### Task 1: Version và kiểm kê toàn bộ writer

**Files:** Modify `src/modules/finished-goods/infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema.ts`, `schemas/epc-match.schema.ts`, `src/modules/order/schemas/manufacturing-order.schema.ts`, `src/modules/inventory/infrastructure/persistence/mongodb/schemas/inventory-audit.schema.ts`; writer dưới đây; test tại `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/mo-swap-revision.spec.ts` (mới).

**Interfaces:** `revision` là số nguyên không âm; thao tác ghi dùng `$inc: { revision: 1 }` hoặc biểu thức pipeline tương đương `{ $add: [{ $ifNull: ['$revision', 0] }, 1] }`.

- [ ] Kiểm kê bằng tìm tất cả model, alias, raw collection, plugin và migration ghi bốn collection; phân loại writer đang chạy, tool offline và read-only. Đặc biệt kiểm tra `finished-goods-epc.repository.ts`, `stock-transaction-mongo.repository.ts`, `inventory-ledger.repository.ts`, `manufacturing-order-exchange-ledger.repository.ts`, `order/order.task.ts`, `inventory-audit.repository.ts` (kể cả supplemental/checkout), `epc-match.cdc.ts`, các handler delete/restore và `third-party-api.consumer.ts`. `inventory-audit-checkout-pipeline.builder.ts` còn ghi bằng `$merge` trực tiếp vào `mo_inventory_audit`: `whenMatched: 'merge'` hiện không tăng revision và không đi qua middleware model. Không coi danh sách này là đầy đủ nếu search tìm thêm.
- [ ] Viết test fail cho mỗi dạng write thực tế: classic update, pipeline update, bulk update/upsert, `updateManyDeleted`, insert; document thiếu version → 1; version 4 → 5; giữ nguyên filter, session, increments và hành vi soft-delete. Thêm test cho stock-in, rollback, ERP sync và audit checkout làm revision đổi.
- [ ] Chạy `pnpm exec jest --runInBand --runTestsByPath src\\modules\\finished-goods\\infrastructure\\persistence\\mongodb\\repositories\\specs\\mo-swap-revision.spec.ts`; xác nhận fail do revision chưa tăng.
- [ ] Sửa các writer đã kiểm kê, bao gồm cả upsert/insert, giữ transaction và điều kiện nghiệp vụ cũ. Với `$merge` audit, test cả nhánh insert lẫn nhánh matched: nhánh matched phải tăng revision của document đích nguyên tử, không dùng revision của document nguồn hay ghi đè field đích ngoài semantics `merge`. Không dùng middleware làm giải pháp duy nhất nếu không bao phủ bulk/pipeline/raw/plugin. Raw migration có thể chạy song song phải tham gia revision hoặc được chặn vận hành khi hệ thống hoạt động.
- [ ] Chạy lại test trên và test hiện có cho từng writer bị sửa; kiểm tra không có writer hoạt động nào bỏ qua revision. Tạo checklist writer trong review của PR, không khẳng định bao phủ writer bên ngoài repository.

### Task 2: Domain tính SwapPlan

**Files:** Modify hai domain model và hai spec trong `src/modules/finished-goods/domain/models/specs/`; create `domain/models/mo-swap-plan.ts`.

**Interfaces:** `MoSwapSnapshot` chứa EPC, match, MO ledger, audit và revision theo quyết định ở trên. `SwapPlan` chứa các update EPC/match, delta MO/audit đã tính, expected revisions và integration intent; `MoExchangeTransaction.exchange()` và `UpsertEpcsMatchTransaction.upsertMatch()` trả plan hoặc kết quả chứa plan, đồng thời giữ event/payload hiện hành. Không đưa query/update Mongo vào domain.

- [ ] Viết test fail cho BR-03/04/05: hai MO nguồn và size `08`/`8`; EPC đã xuất tạo delta nhập và xuất `-1/+1`; EPC đã nhập chỉ delta nhập; EPC chưa nhập không đổi ledger; cùng MO/size không sinh delta; nhiều EPC và nhiều size được cộng đúng; target gần hạn mức thì ném `ExcessInboundOrderException` trước ghi/event.
- [ ] Viết test missing ledger cho EPC đã nhập và chưa nhập trả `MismatchingSizeNumberException`; no target/no EPC, mismatch style/màu/size, fallback và payload/`old_mo_no` giữ nguyên. Với upsert, kiểm tra size đích khác size nguồn và target capacity.
- [ ] Chạy hai domain spec với `pnpm exec jest --runInBand --runTestsByPath src\\modules\\finished-goods\\domain\\models\\specs\\mo-exchange-transaction.model.spec.ts src\\modules\\finished-goods\\domain\\models\\specs\\upsert-epcs-match-transaction.model.spec.ts`; xác nhận ca plan mới fail.
- [ ] Chuyển phép tính delta, audit mặc định và kiểm tra capacity từ repository vào domain. Đối chiếu từng nhánh repository hiện tại, đặc biệt exchange tính EPC `SCANNING` có `previous_status` `IN_STOCK`/`SHIPPED`, trong khi upsert hiện chỉ chuyển ledger cho `IN_STOCK`; không tự mở rộng. Audit chưa có size giữ đúng giá trị mặc định/các trường không liên quan.
- [ ] Chạy lại domain spec và kiểm tra event chỉ được tạo sau validation; không đổi contract event đang dùng.

### Task 3: Mongo UoW và atomic outbox

**Files:** Create `application/ports/mo-swap-unit-of-work.port.ts`, `infrastructure/persistence/mongodb/repositories/mo-swap-unit-of-work.repository.ts`, `schemas/mo-sync-outbox.schema.ts`, `repositories/mo-sync-outbox.repository.ts`, `repositories/specs/mo-swap-unit-of-work.spec.ts`; modify Mongo repository, port và `finished-goods.module.ts`.

**Interfaces:** `ExchangeInput = { deviceSerialNumber: string; sourceMos: string[]; targetMo: string }`; `UpsertInput = { deviceSerialNumber: string; sourceMo: string; targetMo: string; previousStatus: Nullish<FinishedGoodsEpcStatus>; sizeNumber: string; quantity: number }`; `IMoSwapUnitOfWork.loadExchange(input: ExchangeInput): Promise<MoSwapSnapshot>`; `loadUpsert(input: UpsertInput): Promise<MoSwapSnapshot>`; `commit(plan: SwapPlan): Promise<void>`; `ConcurrencyException extends Error`. Handler lấy target ERP qua port hiện có và chuyển cùng snapshot vào domain; commit tự mở session/transaction và không giữ session trong domain.

- [ ] Viết mock tests: snapshot thiếu revision CAS theo quy tắc Task 1; match/audit vắng insert đồng thời → rollback và `ConcurrencyException`; matchedCount khác kỳ vọng → rollback, không có intent; Mongo lỗi bất kỳ khác → giữ nguyên lỗi; write EPC, match, ledger, audit, counter và outbox dùng cùng session.
- [ ] Thêm test snapshot cũ sau stock-in/ERP sync và sau đổi status EPC phải bị từ chối, kể cả plan delta ròng 0; hai transaction cùng counter cho sequence không trùng và thứ tự commit. Mock chỉ chứng minh calls/nhánh; đánh dấu các bảo đảm Mongo thật cần integration ở Task 6.
- [ ] Chạy `pnpm exec jest --runInBand --runTestsByPath src\\modules\\finished-goods\\infrastructure\\persistence\\mongodb\\repositories\\specs\\mo-swap-unit-of-work.spec.ts`; xác nhận fail trước implementation.
- [ ] Implement port/adapter: reads primary snapshot; chỉ thực hiện plan bằng CAS theo revision, validate matched counts; cùng transaction ghi outbox/counter. Nhận diện write conflict và duplicate key **chỉ tại key dự kiến do race** là `ConcurrencyException`; lỗi duplicate khác không được che. Dùng `withTransaction` và tránh double retry domain do driver tự chạy lại callback; domain không nằm trong callback tự retry.
- [ ] Gỡ phép tính và capacity guard khỏi đường exchange/upsert của repository cũ. Signature Mongo hiện tại chỉ có `upsertEpcsMatch(data)`; kiểm kê CDC, third-party và mọi caller trước khi thay đổi; không giả định `insertOnly` vẫn tồn tại ở Mongo. SQL vẫn có `insertOnly`; xác minh semantics thực tế với từng caller trước khi sửa.
- [ ] Chạy UoW spec và các repository spec liên quan. Nếu cần index cho sequence hoặc query outbox: dừng xin phép trước khi tạo index/migration; unique keys EPC/MO/audit hiện có phải được test/kiểm chứng trên DB test.

### Task 4: Handler retry và presentation error

**Files:** Modify hai command handler và spec hiện có, `application/ports/mo-swap-unit-of-work.port.ts`, presentation filter nếu cần.

**Interfaces:** tối đa 3 lần thử tổng cộng; mỗi lần lấy lại toàn bộ snapshot Mongo, lấy target ERP lại trước khi tính domain, tạo aggregate mới, tạo plan mới và commit. Chỉ bắt `ConcurrencyException`; lần thứ 3 ném nguyên exception. EventPublisher chỉ merge/commit aggregate của lần Mongo commit thành công.

- [ ] Test fail: lần đầu conflict, snapshot thứ hai vượt capacity → `ExcessInboundOrderException`, không publish; hai conflict rồi thành công → ba lần đọc/tính, một event; ba conflict → ném `ConcurrencyException`, không publish; lỗi khác → không retry; domain mismatch nổi lên nguyên vẹn.
- [ ] Chạy hai handler spec, xác nhận fail do chưa có retry/UoW.
- [ ] Implement điều phối; bỏ ánh xạ `ManufacturingOrderCapacityExceededError` sang domain exception và bỏ truy cập i18n/HTTP trong hai handler. Không đổi cách presentation filter ánh xạ `MismatchingSizeNumberException` và `ExcessInboundOrderException`.
- [ ] Chạy lại handler spec và `src\\modules\\finished-goods\\presentation\\filters\\mo-exchange.filter.spec.ts`; assert response contract cũ.

### Task 5: Dispatcher tuần tự, crash recovery và CDC

**Files:** Create `infrastructure/queues/mo-sync-outbox.worker.ts`, `infrastructure/queues/specs/mo-sync-outbox.worker.spec.ts`; modify MSSQL repository/SQL, `application/sagas/index.ts`, `finished-goods.module.ts`, MSSQL repository specs.

**Interfaces:** `flush(): Promise<void>` bắt đầu SQL transaction, lấy transaction lock rồi xử lý pending sequence nhỏ nhất; `applyMoSyncIntent(intent, queryRunner): Promise<void>` ghi trong transaction đang giữ lock; intent gồm `sequence`, `operationId`, marker theo EPC, loại exchange/upsert và payload đủ để replay.

- [ ] Viết test fail: sequence 1 thất bại → 2 không chạy; 2 instance chỉ một instance có lock; crash sau SQL commit trước Mongo ack → replay là no-op, sau đó xử lý 2; A→B→A có marker khác và giữ đúng `mo_no_actual`; mất lock/connection không ack; CDC registration fail không ghi SQL; mỗi marker duy nhất theo EPC/operation.
- [ ] Viết hồi quy xuyên `CommitUpsertEpcsMatchConsumer` và `FinishedGoodsAuditRepository`: với hai EPC `E1`,`E2`, marker registry phải bằng chính giá trị trong JSON SQL cho từng EPC, khác nhau giữa EPC và ổn định khi retry. Hiện consumer đăng ký `job.data.sync_id` nhưng repository thay bằng `randomUUID()` lần nữa; mock repository tách rời không phát hiện sai lệch này. Thêm test tương đương cho exchange và kiểm tra A→B→A trên dữ liệu SQL thực tế ở Task 6.
  - Đã bổ sung ca so sánh marker registry với payload SQL trong `commit-upsert-epcs-match.consumer.spec.ts`: test ban đầu **fail** vì repository tạo UUID khác marker đã đăng ký. Sau khi được duyệt, SQL repository giữ marker đã nhận khi `insertOnly = false`; chạy lại test tập trung **2/2 pass**. Ca này mock ranh giới SQL/Redis, không kết nối DB. Các phần còn lại của bước này chưa thực hiện.
- [ ] Test SQL repository bằng mock query runner: `sp_getapplock` thành công/thất bại, transaction và update dùng cùng runner, parameterized SQL, marker trùng không update; giữ semantics exchange chỉ update dòng đang tồn tại và upsert insert/update theo `insertOnly`. Test duplicate batch EPC theo hành vi hiện tại và giới hạn parameter/chunk. Kiểm chứng connection/khóa thật bằng integration test.
- [ ] Test transaction WMS cập nhật match và **cả hai** bảng lịch sử: một trong ba bước SQL lỗi → rollback, không ack intent; crash sau commit → retry không làm thay đổi `old_mo`/ledger hay tạo update dư; echo bị lọc nhưng hai bảng lịch sử vẫn khớp match.
- [ ] Chạy worker spec và MSSQL spec; xác nhận các ca mới fail.
- [ ] Implement dispatcher và SQL idempotency với lock đến SQL commit và replay an toàn trước Mongo ack. Dùng retry có backoff và log kỹ thuật không chứa EPC/payload; lỗi không xóa intent, không TTL và không nhảy thứ tự. Giữ event handler nội bộ, loại hai saga enqueue khỏi đăng ký để không phát đôi; kiểm tra không còn caller khác dựa vào saga đó.
- [ ] Chạy lại test. Chỉ mock không đủ chứng minh SQL session lock, crash window, Mongo transaction hay CDC: phải có test integration test-only ở Task 6 trước triển khai.

### Task 5A: CDC hai chiều và test hồi quy

**Files:** `src/modules/finished-goods/infrastructure/cdc/epc-match.cdc.ts`; tạo `src/modules/finished-goods/infrastructure/cdc/specs/epc-match.cdc.spec.ts`; test watcher tại thư mục specs hiện có của `src/databases/cdc/services`; repository specs Mongo/MSSQL hiện có. Đọc `TESTING.md` và chờ duyệt ma trận trước khi viết test.

**Interfaces:** CDC xử lý `CdcChangeContext` theo thứ tự LSN/command hiện có. Ranh giới SQL và Mongo không có transaction chung: adapter phải cho phép retry an toàn hoặc quarantine có thể xử lý lại, không giả vờ rollback xuyên database. Kết quả xử lý lỗi/checkpoint và semantics ledger chỉ xác định sau khi chốt các câu hỏi ở ma trận.

- [ ] Test insert, update, delete theo ma trận đã duyệt: insert/update map `EPC_Code`, MO gốc/thực tế, size và attributes sang Mongo; delete không gây ghi nếu quy tắc hiện tại được xác nhận. Update phải kiểm tra nội dung và session SQL của cả hai bảng; insert không sửa hai bảng.
- [ ] Test data: `mo_no_actual` khác rỗng dùng MO thực tế; null hoặc `''` dùng MO gốc; `08/09` với ledger `09`–`12` chọn `09`. Thêm ca thiếu MO/ledger, không có size khớp, record không tồn tại trong một hoặc cả hai bảng, nhiều record cùng EPC và duplicate source EPC. Không giả định `Map.get(mo)` luôn có giá trị hoặc `.find(...)` luôn trả size; kiểm tra không có ghi sai và lỗi được báo rõ.
- [ ] Test trạng thái EPC và đối soát: kiểm tra trạng thái `finished_goods_epcs`, `finished_goods_epcs_match`, MO nguồn/đích và audit; replay cùng batch không được chuyển ledger hai lần. EPC đã xuất chuyển `stocked_in_qty` và `shipped_out_qty` từ nguồn sang đích mỗi trường `-1/+1`; các trường hợp còn lại giữ nghiệp vụ cũ. Có ca `SCANNING/IN_STOCK`, đã nhập, đã xuất, chưa nhập, cùng MO và đổi size. Nếu không thể xác định trạng thái tương đương giữa CDC và luồng cũ, dừng hỏi thay vì đoán.
- [ ] Test hồi quy hạ tầng: SQL query thứ hai lỗi → rollback, release và lỗi phải được báo cho watcher; hiện `catch` chỉ rollback rồi nuốt lỗi. Kiểm tra watcher hiện quarantine khi `handle()` throw rồi vẫn advance checkpoint; nếu chọn retry thay quarantine phải thiết kế thay đổi có kiểm thử đối với **các CDC handler khác**, không giả định throw tự retry.
- [ ] Test crash sau Redis consume marker nhưng trước checkpoint: replay không được xử lý echo như external update rồi ghi sai Mongo/ledger. Test nhiều row có marker trùng, net/all changes và `__origin_changed` theo watcher thực tế; Redis lỗi không được advance checkpoint. Không khẳng định retry marker dùng một lần an toàn nếu chưa chứng minh.
- [ ] Test Mongo update pipeline hợp lệ (mỗi stage là object, không có array lồng); code `upsertEpcsMatch` hiện có array lồng trong `update`, cần ca regression assert cấu trúc và test Mongo test-only khi guard sẵn sàng.
- [ ] Test nội dung SQL exchange theo schema test: định danh cột EPC, `mo_no`/`mo_no_actual`, target đã là MO và trường hợp A→B→A. SQL exchange hiện dùng `target.epc` trong khi entity khai báo `EPC_Code`; xác minh metadata test trước khi kết luận cột sai. Đối chiếu logic `mo_no_actual` của SQL exchange/upsert và CDC trước khi đổi behavior.
- [ ] Chạy test mock tập trung cho CDC, watcher, Mongo và SQL repository. Chỉ khi user yêu cầu/duyệt sửa lỗi, sửa từng lỗi đã tái hiện bằng test RED→GREEN; báo riêng các lỗi chưa xác minh. Không dùng production database.

### Task 6: Cutover, third-party writers, xác minh và tài liệu

**Files:** Modify `src/modules/finished-goods/README.md`; test hiện có liên quan và test integration mới trong `repositories/specs`. Đọc `src/modules/inventory/README.md` và `src/modules/order/README.md` nếu được bổ sung; tại thời điểm lập kế hoạch hai file này chưa tồn tại.

- [ ] Kiểm kê caller SQL trực tiếp `third-party-api.service.ts`, `third-party-api/queues/third-party-api.consumer.ts`, hai BullMQ consumer cũ và mọi caller khác. Ghi rõ writer nào có thể sửa cùng EPC và có cần tham gia ordering. Không khẳng định khóa của worker kiểm soát SQL writer không cùng giao thức.
- [ ] Định nghĩa cutover trong README: tạm dừng tất cả writer liên quan; xả/xác minh hai queue cũ và các job retry/failed trước khi bật outbox; triển khai đồng bộ toàn bộ writer revision; xác minh mọi instance đã nâng cấp; chỉ sau đó mở lại ghi. Không tự thực hiện thay đổi vận hành; nếu không thể quiesce mọi writer hoặc không chứng minh third-party ordering, **không kích hoạt dispatcher trong production**.
- [ ] Test mock cutover: event nội bộ không enqueue job cũ; third-party `insertOnly` vẫn hoạt động. Chứng minh failure được báo/log, không chuyển thành success.
- [ ] Trên Mongo replica set và MSSQL test được guard, test đồng thời hai handler, stock-in/ERP-sync xen kẽ; transaction rollback giữa từng bước; sequence commit order; hai worker/mất SQL session, crash sau commit, replay, CDC echo và A→B→A. Với CDC external, kiểm tra dữ liệu cuối ở cả hai bảng lịch sử SQL, match/EPC Mongo, MO nguồn/đích và audit theo ma trận đã duyệt; test lỗi SQL sau Mongo commit và replay. Dùng barrier/latch, không sleep cố định. Nếu Docker/test SQL không sẵn sàng hoặc guard chưa đủ thì báo blocker; không thay bằng test mock và tuyên bố đã chứng minh concurrency.
- [ ] Ghi rõ giới hạn ERP: `getOneRawManufacturingOrder` đọc SQL riêng, không thể lock snapshot ERP cùng Mongo. Xác minh các field ERP làm invariant và tác động thay đổi đồng thời; nếu không có cơ chế version/nguồn thẩm quyền được thống nhất, báo rủi ro và không khẳng định atomic cross-database.
- [ ] Chạy test tập trung của Task 1–5A, lint giới hạn file sửa, `pnpm typecheck`, `pnpm build` sau khi bảo đảm output build không xóa file người dùng; chạy `pnpm lint` và `pnpm test` đầy đủ chỉ khi chứng minh an toàn theo hướng dẫn repo. Ghi rõ từng lệnh/kết quả/chưa chạy.
- [ ] Cập nhật README mục 5.3, 7.5–7.6, 9.1–9.3 và vận hành outbox: at-least-once, head-of-line blocking, cách nhận diện backlog/retry, giới hạn writer ngoài giao thức và điều kiện rollout/rollback.
- [ ] Nhờ reviewer độc lập review diff theo yêu cầu người dùng, gồm crash consistency, ordering đa instance, invariant, CDC và cutover; sửa lỗi quan trọng rồi chạy lại test bị ảnh hưởng.
