---
module: inventory
status: stable
owner: quanghiep03198
bounded_context: inventory
entrypoints:
   - src/modules/finished-goods/inventory.module.ts
   - src/modules/finished-goods/presentation/controllers/inventory.controller.ts
depends_on: [OrderModule, FinishedGoodsModule, ThirdPartyApiModule]
used_by: [FinishedGoodsModule, StatisticModule]
last_reviewed: 2026-12-22
---

# Inventory - Tồn kho thành phẩm

## 1. Phạm vi

**Chịu trách nhiệm**

- Là sổ cái ghi lại số lượng nhập xuất của từng lệnh sản xuất hàng tháng

**Không chịu trách nhiệm** (thuộc module khác)

- Lấy dữ liệu/xuất file lịch sử nhập xuất hàng theo chỉ lệnh → xem `ReportModule`

## 2. Thuật ngữ nghiệp vụ

<table>
   <thead>
      <tr>
         <th style="width: 20%; text-align: left;">Thuật ngữ</th>
         <th style="width: 60%; text-align: left;">Định nghĩa</th>
         <th style="width: 20%; text-align: left;">Tên trong code</th>
      </tr>
   </thead>
   <tbody>
      <tr>
         <td>Tồn đầu kỳ</td>
         <td>Số lượng tồn kho tính từ thời điểm đầu tháng cũng chính là số lượng tồn cuối kỳ của tháng trước đó.</td>
         <td><code>beginning_inventory_qty</code></td>
      </tr>
      <tr>
         <td>Tồn cuối kỳ</td>
         <td> Số lượng tồn kho còn lại đến ngày thời điểm trong tháng hiện tại hay ngày cuối cùng trong tháng. Công thức tính: <strong>Đầu kỳ + Nhập + Nhập bổ sung - Xuất - Xuất bổ sung</strong>
         </td>
         <td><code>final_inventory_qty</code></td>
      </tr>

   </tbody>
</table>

## 3. Quy tắc nghiệp vụ & bất biến (Invariants)

Những điều **luôn phải đúng**. Mỗi quy tắc có mã để tham chiếu trong code, test và PR.

<table>
  <thead>
    <tr>
      <th style="width: 10%; text-align: left;">Mã</th>
      <th style="width: 55%; text-align: left;">Quy tắc</th>
      <th style="width: 35%; text-align: left;">Nơi thực thi</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td><code>BR-01</code></td>
      <td>Số lượng tồn đầu kỳ của tháng này phải luôn bằng số lượng tồn cuối kỳ của tháng trước đó.</td>
      <td><a href='./domain/models/checkout-inventory-audit.model.ts#sym:generateNextMonthRecords'><code>generateNextMonthRecords</code></a></td>
    </tr>
    <tr>
      <td><code>BR-02</code></td>
      <td>Số lượng điều chỉnh nhập kho + Tồn đầu kỳ + Số lượng đã nhập thêm trong tháng phải luôn nhỏ hơn hoặc bằng số lượng đặt hàng.</td>
      <td><a href='./domain/models/update-supplemental-qty.model.ts#sym:updateSupplementalQty'><code>updateSupplementalQty</code></a></td>
    </tr>
    <tr>
      <td><code>BR-03</code></td>
      <td>Số lượng điều chỉnh xuất kho + Số lượng xuất kho thực tế phải luôn nhỏ hơn số lượng tồn khả dụng</td>
      <td>
          <a href='./domain/models/update-supplemental-qty.model.ts#sym:updateSupplementalQty'><code>updateSupplementalQty</code></a> 
      </td>
    </tr>
    <tr>
      <td><code>BR-04</code></td>
      <td>Không được sửa kết đơn cách đây 2 tháng trở về trước, chỉ có thể sửa các kết đơn của tháng trước nếu trong thời hạn cho phép (2 ngày). Quá thời gian này.</td>
       <td>
          <a href='./domain/models/checkout-inventory-audit.model.ts#sym:checkCheckoutState'><code>checkCheckoutState</code></a>
      </td>
    </tr>
  </tbody>
</table>

## 4. Vòng đời / máy trạng thái

```mermaid
stateDiagram-v2
  direction LR

  state "Chờ kết đơn (pending)" as PENDING
  state "Đã kết đơn (completed)" as COMPLETED

  [*] --> PENDING: tạo kỳ kiểm kê tháng
  PENDING --> PENDING: nhập kho / tăng tồn
  PENDING --> PENDING: xuất kho / trừ tồn
  PENDING --> PENDING: tăng nhập bổ sung / tăng tồn cuối kỳ
  PENDING --> PENDING: tăng xuất bổ sung / giảm tồn cuối kỳ
  PENDING --> COMPLETED: kết đơn tháng
  COMPLETED --> PENDING: tạo kỳ tháng mới / tồn đầu kỳ = tồn cuối kỳ trước
```

Tồn cuối kỳ được tính theo công thức: `tồn đầu kỳ + nhập kho thực tế + nhập bổ sung - xuất kho thực tế - xuất bổ sung`.

| Từ          | Sang        | Điều kiện / sự kiện            | Tác dụng lên tồn kho / kỳ kiểm kê                                   |
| ----------- | ----------- | ------------------------------ | ------------------------------------------------------------------- |
| `[*]`       | `PENDING`   | Tạo kỳ kiểm kê tháng           | Bắt đầu kỳ ở trạng thái `pending`                                   |
| `PENDING`   | `PENDING`   | Nhập kho                       | Tăng số lượng nhập thực tế, làm tăng tồn                            |
| `PENDING`   | `PENDING`   | Xuất kho                       | Tăng số lượng xuất thực tế, làm giảm tồn                            |
| `PENDING`   | `PENDING`   | Tăng số lượng nhập bổ sung     | Tăng `supplemental_stocked_in_qty`, làm tăng tồn cuối kỳ            |
| `PENDING`   | `PENDING`   | Tăng số lượng xuất bổ sung     | Tăng `supplemental_shipped_out_qty`, làm giảm tồn cuối kỳ           |
| `PENDING`   | `COMPLETED` | Kết đơn tháng                  | Chuyển kỳ hiện tại sang `completed`                                 |
| `COMPLETED` | `PENDING`   | Tạo kỳ kiểm kê tháng tiếp theo | Tạo kỳ mới ở `pending`; tồn đầu kỳ bằng tồn cuối kỳ của tháng trước |

## 5. Giao diện công khai

### 5.1 HTTP API

Các đường dẫn dưới đây lấy từ [InventoryController](./presentation/controllers/inventory.controller.ts), chưa bao gồm global prefix/version của ứng dụng. Các query key có hậu tố `:eq` hoặc `:in` được giữ nguyên như tên query parameter trong controller.

<table>
   <thead>
      <tr>
         <th style="width: 5%; text-align: left;">Method</th>
         <th style="width: 15%; text-align: left;">Đường dẫn</th>
         <th style="width: 60%; text-align: left;">Mục đích / kết quả</th>
         <th style="width: 15%; text-align: left;">Quyền</th>
         <th style="width: 5%; text-align: left;">HTTP thành công</th>
      </tr>
   </thead>
   <tbody>
      <tr>
         <td><code>GET</code></td>
         <td><code>/inventory/audit</code></td>
         <td>Đọc báo cáo kiểm kê tồn kho theo tháng</td>
         <td><code>MANAGER</code>, <code>FG_WAREHOUSE_STAFF</code>, <code>INDUSTRIAL_ENGINEERING_STAFF</code></td>
         <td><code>200</code></td>
      </tr>
      <tr>
         <td><code>GET</code></td>
         <td><code>/inventory/audit/export</code></td>
         <td>Xuất báo cáo kiểm kê tồn kho theo tháng và nhà máy</td>
         <td><code>MANAGER</code>, <code>FG_WAREHOUSE_STAFF</code>, <code>INDUSTRIAL_ENGINEERING_STAFF</code></td>
         <td><code>200</code></td>
      </tr>
      <tr>
         <td><code>PATCH</code></td>
         <td><code>/inventory/audit/update</code></td>
         <td>Cập nhật số lượng nhập/xuất bổ sung cho từng size; trả lại filter query</td>
         <td><code>MANAGER</code>, <code>FG_WAREHOUSE_STAFF</code></td>
         <td><code>201</code></td>
      </tr>
      <tr>
         <td><code>PUT</code></td>
         <td><code>/inventory/audit/checkout/:month</code></td>
         <td>Chốt kiểm kê tồn kho tháng</td>
         <td><code>MANAGER</code>, <code>FG_WAREHOUSE_STAFF</code></td>
         <td><code>201</code></td>
      </tr>
      <tr>
         <td><code>PUT</code></td>
         <td><code>/inventory/audit/checkout/:month/rollback</code></td>
         <td>Hoàn tác chốt kiểm kê tồn kho tháng</td>
         <td><code>MANAGER</code>, <code>FG_WAREHOUSE_STAFF</code></td>
         <td><code>200</code></td>
      </tr>
      <tr>
         <td><code>GET</code></td>
         <td><code>/inventory/summary</code></td>
         <td>Đọc báo cáo tổng hợp tồn kho sản phẩm</td>
         <td><code>MANAGER</code>, <code>FG_WAREHOUSE_STAFF</code>, <code>INDUSTRIAL_ENGINEERING_STAFF</code></td>
         <td><code>200</code></td>
      </tr>
      <tr>
         <td><code>GET</code></td>
         <td><code>/inventory/summary/export</code></td>
         <td>Xuất báo cáo tổng hợp tồn kho sản phẩm</td>
         <td><code>MANAGER</code>, <code>FG_WAREHOUSE_STAFF</code>, <code>INDUSTRIAL_ENGINEERING_STAFF</code></td>
         <td><code>200</code></td>
      </tr>
   </tbody>
</table>

Hai endpoint `export` trả dữ liệu file dạng buffer. Query của API cập nhật được validate theo [inventory-report.dto.ts](./presentation/dto/inventory-report.dto.ts); các giá trị số lượng bổ sung là `number`, còn `size_numcode` là chuỗi không rỗng.

### 5.2 Provider dùng chung giữa các module

Trong phạm vi luồng kiểm kê/tồn kho, bảng dưới đây ghi các provider được export bởi [InventoryModule](./inventory.module.ts) và các module liên quan trực tiếp là [FinishedGoodsModule](../finished-goods/finished-goods.module.ts) và [OrderModule](../order/order.module.ts). Cột cuối phân biệt provider được `InventoryModule` dùng trực tiếp với provider được chia sẻ cho luồng thành phẩm hoặc module khác.

| Module export                                                     | Token / provider                  | Contract và chức năng chính                                                                                                                                           | Liên hệ với InventoryModule                                                                                                                             |
| ----------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [InventoryModule](./inventory.module.ts)                          | `INVENTORY_AUDIT_REPOSITORY`      | [IInventoryAuditRepository](./application/ports/inventory-audit.repository.port.ts): đọc báo cáo/trạng thái chốt tháng, ghi biến động tồn và số lượng bổ sung         | Export sang [FinishedGoodsModule](../finished-goods/finished-goods.module.ts); `InventoryLedgerRepository` dùng để cập nhật audit cùng biến động ledger |
| [InventoryModule](./inventory.module.ts)                          | `MongooseModule`                  | Export model kiểm kê và model điều khiển checkout đã đăng ký trong module                                                                                             | Module export kỹ thuật; không thay thế API nghiệp vụ                                                                                                    |
| [FinishedGoodsModule](../finished-goods/finished-goods.module.ts) | `FINISHED_GOODS_EPC_REPOSITORY`   | [IFinishedGoodsEpcRepository](../finished-goods/application/ports/finished-goods-epc.repository.port.ts): đọc/ghi EPC, chọn EPC nhập/xuất/thu hồi, đổi MO và khớp EPC | `InventoryModule` dùng model EPC qua `MongooseModule`; token repository này phục vụ use case của FinishedGoods                                          |
| [FinishedGoodsModule](../finished-goods/finished-goods.module.ts) | `INVENTORY_LEDGER_REPOSITORY`     | [IInventoryLedgerRepository](../finished-goods/application/ports/inventory-ledger.repository.port.ts): đọc, ghi và rollback biến động ledger MO/size                  | Được `STOCK_TX_REPOSITORY` dùng trong transaction tồn kho thành phẩm                                                                                    |
| [FinishedGoodsModule](../finished-goods/finished-goods.module.ts) | `SHIPPING_PROGRESS_REPOSITORY`    | [IShippingProgressRepository](../finished-goods/application/ports/shipping-progress.repository.port.ts): đọc tiến độ PO/size và cập nhật tiến độ khi xuất kho         | Theo dõi số lượng xuất và hạn mức PO/size                                                                                                               |
| [FinishedGoodsModule](../finished-goods/finished-goods.module.ts) | `STOCK_TX_REPOSITORY`             | [IStockTransactionRepository](../finished-goods/application/ports/stock-transaction.repository.port.ts): nhập, xuất, thu hồi và rollback giao dịch                    | Repository thực hiện transaction; handler FinishedGoods điều phối nghiệp vụ                                                                             |
| [FinishedGoodsModule](../finished-goods/finished-goods.module.ts) | `FINISHED_GOODS_AUDIT_REPOSITORY` | [IFinishedGoodsAuditRepository](../finished-goods/application/ports/finished-goods-audit.repository.port.ts): ghi biến động nhập/xuất, đổi MO và khớp EPC vào MSSQL   | Phục vụ đồng bộ audit/MSSQL; không phải nguồn quyết định rollback                                                                                       |
| [FinishedGoodsModule](../finished-goods/finished-goods.module.ts) | `FinishedGoodsGateway`            | [Gateway Socket.IO](../finished-goods/presentation/gateways/finished-goods.gateway.ts), namespace `finished-goods`                                                    | Phục vụ đồng bộ dữ liệu Deckers; xem mục 5.4                                                                                                            |
| [FinishedGoodsModule](../finished-goods/finished-goods.module.ts) | `MongooseModule`                  | Export model EPC, match, ledger ngày, shipping progress và outbox đã đăng ký trong module                                                                             | `InventoryAuditRepository` inject model EPC và ledger ngày từ module này                                                                                |
| [OrderModule](../order/order.module.ts)                           | `ORDER_REPOSITORY`                | [IOrderRepository](../order/order.repository.interface.ts): truy vấn MO/PO và dữ liệu đơn hàng                                                                        | Được FinishedGoods dùng trong các handler; `InventoryModule` không inject token này trực tiếp                                                           |
| [OrderModule](../order/order.module.ts)                           | `MongooseModule`                  | Export model `ManufacturingOrder` và `PurchaseOrder` đã đăng ký trong module                                                                                          | `InventoryAuditRepository` và `ProductInventoryRepository` inject các model này trực tiếp                                                               |

Để thực hiện một use case đầy đủ, ưu tiên [command](./application/commands) / [query](./application/queries) qua `CommandBus` / `QueryBus`. Không cập nhật EPC hoặc ledger độc lập để mô phỏng một lệnh tồn kho, vì sẽ bỏ qua kiểm tra, transaction hoặc event của luồng tương ứng.

### 5.3 Domain event nội bộ

Các event thuộc `inventory/domain` là event nội bộ của NestJS CQRS, không phải tên message HTTP/SSE/WebSocket.

| Event                                                                                                                                  | Payload                                                                                                                                                             | Phát khi nào                                                                                                                                                                                                                                                              | Consumer / hành động                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [UpdatedInventorySupplementalQtyEvent](./domain/events/updated-inventory-supplemental-qty/updated-inventory-supplemental-qty.event.ts) | `yearMonth`, `manufacturingOrder`, `update: { size_numcode, supplemental_stocked_in_qty, supplemental_shipped_out_qty }[]`, `updatedBy: { username, display_name }` | [UpdateInventorySupplementalQtyHandler](./application/commands/update-inventory-supplemental-qty/update-inventory-supplemental-qty.handler.ts) lưu thay đổi thành công rồi commit event từ [UpdateSupplementalQtyModel](./domain/models/update-supplemental-qty.model.ts) | [InventoryAuditSaga](./application/sagas/inventory-audit.saga.ts) ánh xạ event thành `ReconcileInventorySupplementalQtyCommand`; handler tương ứng gọi repository đối soát MSSQL |
| [CheckedOutInventoryEvent](./domain/events/checked-out-inventory/checked-out-inventory.event.ts)                                       | `month`                                                                                                                                                             | [CheckoutInventoryAuditHandler](./application/commands/checkout-inventory-audit/checkout-inventory-audit.handler.ts) phát sau khi checkout thủ công thực sự hoàn tất (`executed === true`)                                                                                | [CheckedOutInventoryHandler](./domain/events/checked-out-inventory/checked-out-inventory.handler.ts) ghi log checkout thành công                                                 |

[InventoryAuditEventHandlers](./domain/events/index.ts) chỉ đăng ký `CheckedOutInventoryHandler`, và handler này được đưa vào `InventoryModule`. `InventoryAuditSaga` có mã ánh xạ event cập nhật số lượng bổ sung sang command đối soát, nhưng hiện không được đăng ký trong `providers` của [InventoryModule](./inventory.module.ts); vì vậy không nên coi bước saga/reconcile này là consumer đang hoạt động. Checkout tự động qua scheduler cũng không đi qua `CheckoutInventoryAuditHandler`, nên không phát `CheckedOutInventoryEvent`. Module hiện không khai báo domain event riêng cho rollback checkout.

## 6. Mô hình dữ liệu

### 6.1 Collection và vai trò

Các model sau được [InventoryModule](./inventory.module.ts) đăng ký trên `DATA_WAREHOUSE_CONNECTION`:

| Collection                          | Schema                                                                                                     | Dữ liệu chính / vai trò                                                                                                  |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `mo_inventory_audit`                | [MoInventoryAudit](./infrastructure/persistence/mongodb/schemas/inventory-audit.schema.ts)                 | Audit tồn kho theo MO/tháng: trạng thái chốt, vị trí kho, revision và `size_ledger` chứa số lượng theo size              |
| `inventory_audit_control`           | [InventoryAuditControl](./infrastructure/persistence/mongodb/schemas/inventory-closure.schema.ts)          | Document điều khiển checkout (`_id: "checkout"`); lưu `rollback_month` và `revision`                                     |
| `inventory_audit_rollback_snapshot` | [InventoryAuditRollbackSnapshot](./infrastructure/persistence/mongodb/schemas/inventory-closure.schema.ts) | Bản sao audit tháng hiện tại khi rollback, gắn `rollback_month`, `mo_no` và `year_month` để phục vụ tính lại khi kết đơn |
| `inventory_audit_operation_lock`    | [InventoryAuditOperationLock](./infrastructure/persistence/mongodb/schemas/inventory-closure.schema.ts)    | Khóa thao tác checkout/rollback (`_id: "checkout"`), lưu `owner`, `expires_at` và `fenced_at`                            |
| `inventory_audit_write_guard`       | [InventoryAuditWriteGuard](./infrastructure/persistence/mongodb/schemas/inventory-closure.schema.ts)       | Document revision theo tháng/bucket, dùng tạo xung đột ghi giữa checkout và các writer tham gia giao thức                |

Module còn sử dụng model MO/PO từ [OrderModule](../order/order.module.ts), model EPC và ledger ngày từ [FinishedGoodsModule](../finished-goods/finished-goods.module.ts). Tích hợp MSSQL ánh xạ riêng qua [InventoryAuditEntity](./infrastructure/persistence/mssql/entities/inventory-report.entity.ts) tới bảng `dv_invprodmst`.

### 6.2 Liên kết và tham chiếu

| Liên kết                   | Cách lưu / ý nghĩa                                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Audit → MO                 | `mo_no` là chuỗi; virtual `mo_specification` ghép với `ManufacturingOrder.mo_no`                                                          |
| Audit → vị trí kho         | `storage_locations` là mảng ObjectId `ref: StorageLocation`, mặc định `[]` và có autopopulate                                             |
| Audit → số lượng theo size | `size_ledger` là object có key là mã size; mỗi giá trị chứa số lượng đặt, tồn đầu kỳ, nhập/xuất và nhập/xuất bổ sung                      |
| Rollback → snapshot        | `rollback_month` trên control xác định kỳ đang được mở lại; snapshot lưu bản sao audit tháng hiện tại theo MO để hợp nhất khi kết đơn lại |
| Checkout / writer → guard  | Khóa guard có dạng `<year_month>:<bucket>`; writer chọn bucket theo MO, checkout chạm tất cả bucket của các tháng liên quan               |

`ref` và virtual populate hỗ trợ truy vấn nhưng không tạo khóa ngoại hay bảo đảm document được tham chiếu tồn tại. Snapshot và các collection điều khiển liên hệ với audit bằng dữ liệu ứng dụng, không phải FK.

### 6.3 Index và ràng buộc đáng chú ý

- **Một audit cho mỗi MO/tháng:** schema khai báo unique index `{ year_month: 1, mo_no: 1 }`; `InventoryModule` gọi `syncIndexes()` cho model này khi khởi tạo. Đây là cấu hình trong code, không xác nhận index đã tồn tại trên database đang chạy.
- **Audit theo size:** `mo_no`, `year_month`, `inventory_closure_status` và `size_ledger` được khai báo bắt buộc; mỗi size ledger khai báo sáu trường số bắt buộc. Schema dùng custom cast/validation cho các giá trị của `size_ledger`.
- **Giới hạn schema:** `inventory_closure_status` có kiểu TypeScript `pending | completed` nhưng `@Prop` không khai báo enum; các trường số của size không khai báo `min`. Unique index không tự bảo vệ hạn mức số lượng; kiểm tra nghiệp vụ nằm ở domain và luồng ghi tương ứng.
- **Collection điều khiển:** bốn schema checkout dùng `autoCreate: false`, `autoIndex: false` và không khai báo index phụ trong schema; `_id` là khóa document MongoDB. Không có TTL index được khai báo cho `expires_at`.

### 6.4 Trạng thái, số lượng và truy vết

- **Trạng thái chốt:** `pending` là kỳ chưa chốt, `completed` là kỳ đã chốt; `checked_out_at` lưu thời điểm chốt. Khi rollback hợp lệ, repository chuyển kỳ đã chốt về `pending` và bỏ `checked_out_at`.
- **Số lượng theo size:** `order_qty`, `beginning_inventory_qty`, `stocked_in_qty`, `shipped_out_qty`, `supplemental_stocked_in_qty`, `supplemental_shipped_out_qty` được lưu trong `size_ledger.<size>`. Biến động nhập thực tế ghi vào audit là nhập lần đầu cộng nhập lại trừ thu hồi.
- **Tồn cuối kỳ:** getter `final_inventory_qty` tính `beginning_inventory_qty + stocked_in_qty + supplemental_stocked_in_qty - shipped_out_qty - supplemental_shipped_out_qty`; đây là giá trị tính toán, không phải trường số được khai báo lưu riêng. Khi checkout, tồn cuối kỳ được dùng tính tồn đầu kỳ tháng kế tiếp.
- **Phục hồi:** snapshot và `supplemental_edit_fields` hỗ trợ hợp nhất số lượng đã thay đổi trong lúc rollback; snapshot và dấu `rollback_month` được xóa sau khi kết đơn lại thành công.
- **Đồng thời:** lock checkout có thời hạn 5 phút và được kiểm tra quyền sở hữu/hạn dùng trước commit. Guard dùng 64 bucket mỗi tháng để tạo xung đột transaction giữa checkout và writer tham gia; không bảo vệ writer bỏ qua giao thức.
- **Truy vết và dữ liệu mở rộng:** audit có `created_at`, `updated_at`, `revision`; repository có thể ghi `updated_by` khi cập nhật bổ sung. Các schema dùng `strict: false`, vì vậy không tự loại bỏ mọi trường ngoài khai báo.

## 7. Luồng xử lý chính

### 7.1 Ghi nhận biến động tồn kho

1. Luồng nhập, xuất, thu hồi và rollback giao dịch thuộc [FinishedGoodsModule](../finished-goods/README.md); repository ledger của module đó gọi `updateInventoryAuditFluctuation` qua [IInventoryAuditRepository](./application/ports/inventory-audit.repository.port.ts).
2. [InventoryAuditRepository](./infrastructure/persistence/mongodb/repositories/inventory-audit.repository.ts) lấy MO và vị trí kho từ EPC đang tồn, rồi cập nhật audit tháng hiện tại theo MO/size.
3. Biến động nhập ghi vào `stocked_in_qty` bằng nhập lần đầu + nhập lại − thu hồi; biến động xuất ghi vào `shipped_out_qty`. Nếu cần, repository tạo audit mới ở trạng thái `pending` và tăng `revision`.

### 7.2 Đọc và xuất báo cáo

1. `GET /inventory/audit` gửi `GetMonthlyInventoryAuditQuery`; repository đọc audit theo tháng, populate thông tin MO/vị trí kho, tính tổng và tồn cuối kỳ theo size và MO. Kết quả gồm `values`, `isClosed`, `isPlaceholder` và `isRollbackEligible`.
2. Trong thời gian rollback, báo cáo tháng hiện tại hợp nhất snapshot đã lưu với biến động và các trường bổ sung mới. `GET /inventory/audit/export` dùng cùng repository, hỗ trợ danh sách MO và tạo Excel; header nhà máy được dùng cho tiêu đề worksheet.
3. `GET /inventory/summary` dùng [ProductInventoryRepository](./infrastructure/persistence/mongodb/repositories/product-inventory.repository.ts) tổng hợp danh sách MO tồn, PO xuất và số lượng theo size theo các bộ lọc sản phẩm. Repository chọn tháng audit mới nhất; `GET /inventory/summary/export` xuất danh sách MO tồn thành Excel.

### 7.3 Điều chỉnh số lượng nhập/xuất bổ sung

1. `PATCH /inventory/audit/update` validate query và body, rồi gửi `UpdateInventorySupplementalQtyCommand` tới [handler](./application/commands/update-inventory-supplemental-qty/update-inventory-supplemental-qty.handler.ts). Handler đọc audit theo MO/tháng; nếu không có dòng báo cáo, handler kết thúc mà không ghi hoặc phát event.
2. [UpdateSupplementalQtyModel](./domain/models/update-supplemental-qty.model.ts) thay giá trị bổ sung theo size được gửi và kiểm tra tổng nhập, tổng xuất so với số lượng đặt, đồng thời yêu cầu tổng nhập không nhỏ hơn tổng xuất.
3. Repository ghi các trường bổ sung và `updated_by` trong MongoDB transaction, tăng `revision`, kiểm tra kỳ có thể chỉnh sửa và trạng thái `pending`. Nếu đang rollback, repository đánh dấu các trường đã chỉnh sửa để hợp nhất khi kết đơn lại.
4. Sau khi ghi thành công, handler phát `UpdatedInventorySupplementalQtyEvent`. Saga đối soát MSSQL hiện chưa đăng ký trong module; phát event không xác nhận dữ liệu MSSQL đã được cập nhật (mục 5.3).

### 7.4 Kết đơn tháng

1. `PUT /inventory/audit/checkout/:month` gửi command đến [CheckoutInventoryAuditHandler](./application/commands/checkout-inventory-audit/checkout-inventory-audit.handler.ts), sau đó gọi [InventoryClosureService](./application/services/inventory-closure.service.ts). Checkout thủ công chỉ áp dụng cho tháng trước trong ngày 1–2; ngày 2 phải rollback kỳ đó trước khi kết đơn thủ công.
2. Service lấy khóa checkout, mở transaction và kiểm tra lịch, trạng thái rollback, các tháng trước còn `pending`, audit cần chốt và trạng thái tháng kế tiếp. Audit tháng cần chốt phải đủ điều kiện `pending`; tháng kế tiếp không được có bản ghi `completed`.
3. [CheckOutInventoryAuditModel](./domain/models/checkout-inventory-audit.model.ts) tính tồn đầu kỳ tháng kế tiếp từ tồn cuối kỳ tháng chốt và hợp nhất với bản ghi tháng kế tiếp đã có. Sau rollback, model hợp nhất thêm snapshot và các chỉnh sửa trong thời gian mở lại.
4. Repository ghi audit tháng kế tiếp ở `pending`, chuyển audit tháng chốt sang `completed`, ghi `checked_out_at` và tăng revision trong cùng transaction. Khi kết đơn lại sau rollback, repository xóa snapshot và dấu rollback. Handler chỉ phát `CheckedOutInventoryEvent` sau khi checkout thủ công thực sự hoàn tất.
5. [Scheduler](./infrastructure/tasks/inventory-audit-closure.scheduler.ts) chạy khi ứng dụng khởi động và mỗi phút, xử lý tháng `pending` cũ nhất trước. Tự động chốt tháng trước từ ngày 2, hoặc các tháng cũ hơn; nếu kỳ đang rollback trong ngày 2 thì tạm dừng. Lỗi scheduler được ghi log. Lịch dùng thời gian ứng dụng.

### 7.5 Rollback checkout

1. `PUT /inventory/audit/checkout/:month/rollback` gửi command đến [rollback handler](./application/commands/rollback-checkout-inventory-audit/rollback-checkout-inventory-audit.handler.ts) và `InventoryClosureService`.
2. Chỉ tháng trước trong ngày 2 mới được rollback; các audit của tháng đó phải cùng `completed` và có cùng `checked_out_at`. Service lấy khóa, mở transaction và chuẩn bị write guard cho kỳ rollback và tháng hiện tại.
3. Repository lưu snapshot audit tháng hiện tại, xóa các bản ghi tháng hiện tại, mở lại kỳ trước thành `pending`, bỏ `checked_out_at` và ghi `rollback_month` vào control. Sau khi kiểm tra khóa còn hiệu lực, transaction mới commit.
4. Báo cáo tháng hiện tại tiếp tục kết hợp snapshot với thay đổi mới. Khi kết đơn lại, tồn đầu kỳ tháng hiện tại được tính lại và hợp nhất với dữ liệu phát sinh; rollback không phát domain event riêng.

### 7.6 Transaction và đồng thời

- Checkout và rollback dùng khóa `checkout` có thời hạn 5 phút; trước commit, service kiểm tra lại chủ sở hữu và thời hạn khóa trong transaction. Các bước ghi audit, control và snapshot của mỗi thao tác cùng transaction.
- [Write guard](./infrastructure/persistence/mongodb/repositories/inventory-audit-write-guard.ts) chia mỗi tháng thành 64 bucket: checkout/rollback chạm tất cả bucket của các tháng liên quan, còn writer tham gia chạm bucket của MO. Xung đột được MongoDB xử lý trong transaction; writer không dùng guard không được cơ chế này bảo vệ.
- Kiểm tra hạn mức bổ sung được thực hiện trên dữ liệu handler đọc trước khi repository mở transaction ghi. Không nên coi write guard là cơ chế kiểm lại toàn bộ hạn mức của snapshot cũ khi có cập nhật đồng thời.
- Luồng EPC, ledger và đồng bộ MSSQL/Redis thuộc FinishedGoods; xem [tài liệu FinishedGoods](../finished-goods/README.md) để biết các điều kiện vận hành và giới hạn của những luồng đó.

## 8. Xử lý lỗi

Các tên trong bảng là **class exception nội bộ**, không phải mã lỗi được bảo đảm có trong response. Mã HTTP phụ thuộc filter của endpoint; thông báo nghiệp vụ được dịch theo ngôn ngữ request.

### 8.1 Kiểm kê tồn kho (`InventoryModule`)

Các endpoint điều chỉnh bổ sung, checkout và rollback checkout dùng [InventoryAuditExceptionFilter](./presentation/filters/inventory-audit.filter.ts):

| Exception                                                                                                                   | Tình huống                                                                          | HTTP              |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------- |
| `SupplementalQtyExcessException`                                                                                            | Số lượng điều chỉnh làm vượt hạn mức hoặc số xuất lớn hơn số nhập khả dụng          | `400 Bad Request` |
| `CheckoutTimeNotElapsedException`, `CheckoutNotAvailableException`                                                          | Tháng hoặc thời điểm không nằm trong lịch cho phép checkout                         | `400 Bad Request` |
| `AlreadyCheckedOutException`                                                                                                | Kỳ đã được kết đơn                                                                  | `409 Conflict`    |
| `DuplicatedCheckoutProcessException`, `ClosureLockExpiredException`                                                         | Đang có thao tác checkout/rollback khác hoặc khóa không còn hiệu lực                | `409 Conflict`    |
| `RollbackNotAvailableException`, `CheckoutNotRollbackableException`                                                         | Ngoài thời gian cho phép rollback hoặc kỳ không đủ điều kiện rollback               | `409 Conflict`    |
| `EarlierRollbackUnresolvedException`, `ManualCheckoutRequiresRollbackException`                                             | Còn kỳ rollback chưa xử lý hoặc checkout thủ công ngày 2 chưa rollback kỳ tương ứng | `409 Conflict`    |
| `EarlierInventoryMonthPendingException`, `InventoryNotEligibleForCheckoutException`, `NextInventoryMonthCompletedException` | Có tháng trước chưa chốt, kỳ cần chốt không đủ điều kiện hoặc tháng kế tiếp đã chốt | `409 Conflict`    |

Filter giữ mã của `HttpException` (ví dụ `ConflictException` khi audit không còn được chỉnh sửa), ánh xạ `TokenExpiredError` sang `401`; lỗi không được nhận diện mặc định là `500`. Đọc và xuất báo cáo dùng filter chung, không dùng bảng ánh xạ checkout này.

### 8.2 Lỗi nghiệp vụ FinishedGoods liên quan

Các exception dưới đây thuộc [domain exceptions](../finished-goods/domain/exceptions) và [application exceptions](../finished-goods/application/exceptions) của FinishedGoods, không phải exception riêng của `InventoryModule`.

Với `stock-in`, `stock-out` và `recall`, [StockExceptionFilter](../finished-goods/presentation/filters/stock-exception.filter.ts) ánh xạ:

| Exception                                                                                         | Tình huống                                                  | HTTP qua StockExceptionFilter |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------- |
| `ExcessInboundOrderException`                                                                     | Số lượng nhập vượt hạn mức                                  | `400 Bad Request`             |
| `ExcessOutboundOrderException`                                                                    | Số lượng xuất vượt hạn mức                                  | `400 Bad Request`             |
| `InsufficientInventoryException`                                                                  | Tồn kho không đủ                                            | `400 Bad Request`             |
| `NoEligibleInStockEpcException`, `NoEligibleRecallEpcException`, `NoEligibleStockOutEpcException` | Không có EPC đủ điều kiện nhập, thu hồi hoặc xuất tương ứng | `400 Bad Request`             |
| `StockTransactionNotRollbackableException`, `NoStockTransactionRolledbackException`               | Giao dịch hoặc dữ liệu không còn đủ điều kiện hoàn tác      | `422 Unprocessable Entity`    |
| `NoManfacturingOrderLedgerUpdatedException`                                                       | Không cập nhật được ledger MO theo điều kiện ghi            | `422 Unprocessable Entity`    |
| `UpdateFinishedGoodsEpcsConflictException`                                                        | Không cập nhật đủ EPC theo điều kiện ghi                    | `422 Unprocessable Entity`    |

**Lưu ý:** `DELETE /finished-goods/transactions/:stockFlow/:transactionId` hiện dùng [HttpExceptionFilter](../../common/filters/http-exception.filter.ts), không dùng `StockExceptionFilter`. Do đó các exception rollback kế thừa `Error` ở bảng trên mặc định thành `500` tại endpoint này, không phải `422`.

Với `exchange-manufacturing-order` và `upsert-epcs-match`, [MoExchageExceptionFilter](../finished-goods/presentation/filters/mo-exchange.filter.ts) ánh xạ:

| Exception                                                             | Tình huống                                                | HTTP qua MoExchageExceptionFilter                                                                                   |
| --------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ExcessInboundOrderException`                                         | Vượt hạn mức nhập của MO                                  | `400 Bad Request`                                                                                                   |
| `MismatchingMoSpecsException`, `MismatchingSizeNumberException`       | Thông số MO hoặc size không khớp                          | `400 Bad Request`                                                                                                   |
| `NoExchangableEpcException`                                           | Không có EPC có thể trao đổi                              | `404 Not Found`                                                                                                     |
| `NoExchangableMoException`, `ManufacturingOrderCapacityExceededError` | Không có MO đích phù hợp hoặc guard cập nhật MO không đạt | `500 Internal Server Error` theo nhánh mặc định của filter, nếu exception đến filter mà không được chuyển đổi trước |

Hai filter FinishedGoods mặc định trả `500` cho exception không được ánh xạ. Không áp dụng mã HTTP của một filter cho endpoint dùng filter khác.

## 9. Quyết định thiết kế (vì sao làm vậy)

### 9.1 Tách luồng đọc, ghi và quy tắc nghiệp vụ

- Controller chuyển yêu cầu qua `QueryBus` hoặc `CommandBus`; handler điều phối, còn [domain model](./domain/models) kiểm tra điều chỉnh số lượng và tính toán checkout/rollback.
- [Repository port](./application/ports) tách use case khỏi cách lưu MongoDB/MSSQL. CQRS ở đây không đồng nghĩa event sourcing hoặc bắt buộc dùng database đọc/ghi riêng.
- **Đánh đổi:** thêm handler, port và model cần duy trì. Kiểm tra domain trên snapshot không tự bảo vệ khỏi mọi thay đổi đồng thời; giới hạn của luồng điều chỉnh được nêu ở mục 7.6.

### 9.2 Audit theo MO, tháng và size

- `mo_inventory_audit` lưu tồn đầu kỳ, biến động thực tế và điều chỉnh bổ sung theo MO/tháng/size; tồn cuối kỳ được tính từ các số này. Cấu trúc này phục vụ báo cáo và chuyển số dư sang tháng tiếp theo.
- Unique index `{ year_month, mo_no }` chống trùng audit của cùng kỳ và MO, không tự bảo vệ hạn mức. Model MO/PO và ledger ngày thuộc các module khác; audit tháng không thay thế dữ liệu nguồn đó.
- **Đánh đổi:** dữ liệu tổng hợp phải được cập nhật nhất quán với biến động nguồn; unique index không thay thế transaction hay kiểm tra nghiệp vụ.

### 9.3 Checkout, rollback và bảo vệ đồng thời

- [InventoryClosureService](./application/services/inventory-closure.service.ts) điều phối lịch, lock và transaction; domain model tính tháng mới và hợp nhất dữ liệu. Snapshot tháng hiện tại cho phép mở lại kỳ trước mà vẫn giữ dữ liệu phát sinh để kết đơn lại.
- Lock checkout, fencing và write guard theo tháng/bucket giúp phát hiện xung đột giữa checkout/rollback và các writer tham gia giao thức. Các thay đổi audit, snapshot và control của checkout/rollback được ghi cùng MongoDB transaction.
- **Đánh đổi:** transaction cần MongoDB hỗ trợ transaction; guard không bảo vệ writer bỏ qua giao thức và không kiểm lại mọi hạn mức trên snapshot cũ. Scheduler và thời hạn thao tác phụ thuộc thời gian ứng dụng.

### 9.4 Ranh giới tích hợp MSSQL

- MongoDB lưu audit và trạng thái checkout của module. [InventoryAuditEntity](./infrastructure/persistence/mssql/entities/inventory-report.entity.ts) và repository đối soát phục vụ tích hợp MSSQL; hai database không cùng một transaction.
- `InventoryAuditSaga` hiện chưa được đăng ký trong `InventoryModule`, nên event cập nhật bổ sung không chứng minh đã đối soát MSSQL. Trạng thái đồng bộ không được suy ra chỉ từ kết quả ghi MongoDB; xem mục 5.3.

Hướng dẫn sửa đổi và kiểm thử nằm trong [TESTING.md](./TESTING.md).

## 10. Việc còn tồn đọng

- [ ] Thiếu E2E test và Integration test cho toàn bộ chức năng trong module
- [ ] Chưa update lại document Postman
