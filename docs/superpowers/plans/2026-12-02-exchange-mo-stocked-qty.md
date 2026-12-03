# Kế hoạch triển khai bù trừ số lượng nhập kho khi chuyển MO

> **Dành cho agent thực thi:** BẮT BUỘC dùng skill `superpowers:subagent-driven-development` (khuyến nghị) hoặc `superpowers:executing-plans` để thực hiện lần lượt từng công việc. Theo dõi tiến độ bằng checkbox (`- [ ]`).

**Mục tiêu:** Đảm bảo số lượng nhập kho trong `manufacturing_orders` và `mo_inventory_audit` của tháng hiện tại được bù trừ chính xác khi EPC được chuyển giữa các MO.

**Kiến trúc:** Mở rộng `FinishedGoodsEpcRepository.exchangeManufacturingOrder` để đọc MO nguồn và size trước khi chuyển, chỉ nhóm EPC đồng thời có `status = scanning` và `previous_status = instock`, sau đó cập nhật EPC cùng hai collection ledger trong transaction MongoDB hiện có. Dùng upsert nếu chưa có audit tháng hiện tại và khởi tạo dữ liệu từ MO tương ứng.

**Công nghệ:** TypeScript, Mongoose, MongoDB transaction, Jest.

**Tài liệu thiết kế:** `docs/superpowers/specs/2026-12-02-exchange-mo-stocked-qty-design.md`

## Bổ sung: bù trừ khi cập nhật EPC match

Lượt đổi size 08 được ghi trong một transaction chỉ cập nhật hai collection EPC, bao gồm cả `cust_shoes_style`; thao tác này phù hợp với luồng upsert, không phải cập nhật chỉ `mo_no` của exchange. Thiết kế bổ sung đã được phê duyệt cho cả hai luồng.

### Công việc bổ sung: Dùng chung bù trừ cho exchange và upsert

**Files:**
- Sửa: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/finished-goods-epc.repository.ts`
- Sửa: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts`
- Tham chiếu: `docs/superpowers/specs/2026-12-02-exchange-mo-stocked-qty-design.md`

**Giao diện:** Giữ nguyên chữ ký `exchangeManufacturingOrder` và `upsertEpcsMatch`. Logic riêng tư dùng chung nhận các thay đổi gộp theo MO/size và áp dụng ledger, audit và guard trong session hiện tại.

**Kiểm thử rủi ro:**
- EPC đủ điều kiện chuyển MO khác: giảm nguồn, tăng đích, tạo audit thiếu và cập nhật cả hai collection EPC.
- Đổi size trong cùng MO: trừ size cũ, cộng size mới; MO/size không đổi và chạy lại không làm thay đổi ledger.
- Hai điều kiện trạng thái phải đồng thời đúng; chế độ `insertOnly` giữ nguyên hành vi.
- Vượt giới hạn đích hoặc thiếu ledger/size: lỗi và rollback mọi collection; trường hợp đúng giới hạn được chấp nhận.
- Nhiều EPC/MO/size được gộp đúng, audit tháng trước không đổi và các test exchange hiện có vẫn thành công.

- [ ] Cho phép integration test chọn database qua `EXCHANGE_MO_TEST_MONGO_DB`, mặc định giữ `GL_data_warehouse`; chỉ cho phép kết nối local và chỉ dọn fixture riêng.
- [ ] Thêm test integration cho các tình huống trên với database `GL4_data_warehouse`, chạy test upsert và xác nhận thất bại trước khi sửa.
- [ ] Trích logic ledger/audit/guard chung; trong upsert thông thường đọc EPC đủ điều kiện trong transaction trước khi ghi và gộp thay đổi theo MO/size cũ và mới. Bảo toàn event, các cập nhật EPC và `insertOnly`.
- [ ] Chạy lại integration test cùng các test domain và typecheck liên quan; xác nhận không còn fixture test và không thay đổi dữ liệu nghiệp vụ có sẵn.

## Ràng buộc chung

- Dùng MongoDB transaction/session hiện có.
- Chỉ EPC đồng thời có `status = scanning` và `previous_status = instock` được tính vào phần điều chỉnh. Khi người dùng scan, `status` chuyển sang `scanning` còn `previous_status` được giữ nguyên để rollback nếu cần; điều kiện này tránh tính nhầm các document khác.
- Chỉ cập nhật audit tháng hiện tại, định dạng `yyyy-MM`.
- Integration test dùng database local `GL_data_warehouse` và chỉ dọn fixture được tạo với mã định danh duy nhất.
- Integration test chỉ chạy khi đặt `EXCHANGE_MO_TEST_MONGO_URI` thành URI MongoDB local; nếu không đặt, Jest sẽ bỏ qua test này. Ví dụ PowerShell:
  ```powershell
  $env:EXCHANGE_MO_TEST_MONGO_URI = 'mongodb://127.0.0.1:27017,127.0.0.1:27018,127.0.0.1:27019/?replicaSet=rs0'
  ```
- Không thêm dependency.

## Các điểm cần rà soát

- EPC có `status` khác `scanning`, kể cả khi `previous_status = instock`, không được ảnh hưởng số lượng ledger; EPC có `status = scanning` nhưng `previous_status` khác `instock` cũng phải được loại trừ. Kiểm tra cả hai trường hợp bằng integration test.
- Chạy lại thao tác chuyển MO không được cộng/trừ lặp; gọi exchange hai lần và xác nhận ledger không đổi sau lần gọi thứ hai.
- EPC thuộc các MO nguồn hoặc size khác nhau phải được nhóm riêng; xác nhận ledger của từng MO nguồn và đích theo size.
- Nếu MO chưa có audit tháng hiện tại thì phải tạo mới; kiểm tra trường hợp thiếu bản ghi ở cả MO nguồn và MO đích.
- Nếu không có EPC nào thỏa đồng thời hai điều kiện trạng thái thì số lượng MO/audit không được đổi; thêm EPC chỉ đang scanning vào fixture và xác nhận số lượng giữ nguyên.

---

### Công việc 1: Bổ sung integration test cho thao tác chuyển MO trên MongoDB

**Files:**
- Tạo: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts`

**Giao diện:**
- Sử dụng: `FinishedGoodsEpcRepository.exchangeManufacturingOrder(pendingExchangeEpcs: Array<string>, targetMo: string): Promise<void>`.
- Kết quả: Bằng chứng integration cho mức tăng/giảm ledger MO, điều chỉnh/upsert audit tháng hiện tại, trạng thái bị bỏ qua và tính an toàn khi chạy lại.

- [ ] **Bước 1: Viết integration test và xác nhận test thất bại**

Tạo mã định danh riêng cho MO và EPC; kết nối MongoDB local với `dbName: 'GL_data_warehouse'`; đăng ký schema EPC, EPC-match, manufacturing-order và MO inventory audit hiện có; khởi tạo repository cùng transaction host. Tạo dữ liệu cho hai cặp MO nguồn/đích với ledger nhiều size, EPC có trạng thái đủ và không đủ điều kiện, một audit có sẵn và các audit nguồn/đích còn thiếu. Gọi thao tác exchange và xác nhận:
  - mỗi EPC đủ điều kiện làm giảm `stocked_in_qty` của MO nguồn và tăng trường tương ứng ở MO đích theo size;
  - loại trừ EPC có `status != scanning` dù `previous_status = instock`, và EPC có `status = scanning` nhưng `previous_status != instock`;
  - mức thay đổi audit tháng khớp với mức thay đổi ledger MO và các audit tháng hiện tại còn thiếu được tạo mới;
  - chạy lại thao tác exchange không làm thay đổi số lượng lần nữa.

Sử dụng `try/finally` hoặc cleanup của test suite để chỉ xóa các EPC, MO, match và audit được tạo riêng cho test. Tuyệt đối không xóa database.

- [ ] **Bước 2: Chạy test tập trung và xác nhận thất bại do chưa có logic**

Chạy: `pnpm test --runInBand --runTestsByPath src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts`

Kết quả mong đợi: Test kết nối được tới `GL_data_warehouse` local; các assertion về thay đổi đã lưu trong MO/audit thất bại trước khi triển khai logic.

### Công việc 2: Cập nhật bù trừ số lượng trong cùng transaction

**Files:**
- Sửa: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/finished-goods-epc.repository.ts`

**Giao diện:**
- Sử dụng: Fixture và assertion integration từ Công việc 1.
- Kết quả: Bổ sung hạch toán nhập kho theo transaction cho method hiện có `exchangeManufacturingOrder(pendingExchangeEpcs: Array<string>, targetMo: string): Promise<void>`.

- [ ] **Bước 1: Đọc trạng thái EPC trước khi chuyển và nhóm số lượng đủ điều kiện**

Trước khi cập nhật collection EPC nào, đọc các EPC được truyền vào mà `mo_no != targetMo`, chỉ lấy các trường `epc`, `mo_no`, `size_numcode`, `status` và `previous_status`. Chỉ tính một đơn vị cho mỗi EPC đồng thời có `status` là `FinishedGoodsEpcStatus.SCANNING` và `previous_status` là `FinishedGoodsEpcStatus.IN_STOCK`, nhóm theo MO nguồn và size.

- [ ] **Bước 2: Cập nhật ledger số lượng nhập kho của MO**

Inject `ManufacturingOrderModel` đã đăng ký; áp dụng mức giảm theo nhóm cho từng MO nguồn và mức tăng tương ứng cho `targetMo`, dùng đường dẫn động `size_ledger.<size>.stocked_in_qty` cùng session transaction hiện tại.

- [ ] **Bước 3: Upsert ledger audit của tháng hiện tại**

Inject `MoInventoryAuditModel` đã đăng ký; lấy tháng bằng `format(new Date(), 'yyyy-MM')` và áp dụng cùng mức tăng/giảm đã nhóm vào audit tháng của MO nguồn và đích. Upsert các bản ghi còn thiếu với `inventory_closure_status: 'pending'`, đồng thời khởi tạo các trường audit cần thiết theo từng size từ `size_ledger` của MO tương ứng.

- [ ] **Bước 4: Giữ các cập nhật EPC hiện có trong cùng transaction**

Giữ nguyên cập nhật hiện có trên `finished_goods_epcs_match` và `finished_goods_epcs`; dùng cùng session transaction với các thay đổi ledger để nếu xảy ra lỗi, toàn bộ thao tác chuyển sẽ rollback.

- [ ] **Bước 5: Chạy integration test**

Chạy: `pnpm test --runInBand --runTestsByPath src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts`

Kết quả mong đợi: Tất cả assertion đều PASS khi đọc dữ liệu đã lưu trên `GL_data_warehouse` local; các bản ghi fixture do test tạo được dọn sạch.

### Công việc 3: Kiểm tra kiểu dữ liệu và hành vi hiện có

**Files:**
- Kiểm tra: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/finished-goods-epc.repository.ts`
- Kiểm tra: `src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts`

- [ ] **Bước 1: Chạy kiểm tra kiểu dữ liệu của repository**

Chạy: `pnpm typecheck`

Kết quả mong đợi: Kiểm tra kiểu dữ liệu thành công.

- [ ] **Bước 2: Chạy các test repository thành phẩm liên quan**

Chạy: `pnpm test --runInBand --runTestsByPath src/modules/finished-goods/infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts src/modules/finished-goods/infrastructure/persistence/mssql/repositories/specs/finished-goods-audit.repository.spec.ts`

Kết quả mong đợi: Các assertion integration Mongo mới thành công và test exchange MSSQL hiện có vẫn thành công.
