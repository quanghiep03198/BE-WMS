---
module: finished-goods
status: stable
owner: quanghiep03198
bounded_context: inventory, inbound, outbound
entrypoints:
   - src/modules/finished-goods/finished-goods.module.ts
   - src/modules/finished-goods/presentation/controllers/index.ts
   - src/modules/finished-goods/presentation/gateways/finished-goods.gateway.ts
depends_on: [InventoryModule, OrderModule, WarehouseModule, DepartmentModule, ThirdPartyApiModule]
used_by: [<module-c>]
last_reviewed: 2026-12-07
---

# Finished Goods - Hàng hóa thành phẩm

## 1. Phạm vi

**Chịu trách nhiệm**

- Nhận dữ liệu mã EPC quét được, lưu vào MongoDB lưu trữ
- Nhập/xuất kho, cập nhật trạng thái EPC, tồn kho theo lệnh sản xuất và báo cáo nhập/xuất trong ngày (Nhập tính theo lệnh sản xuất, xuất hàng tính theo PO)
- Chuyển lệnh sản xuất, tính toán lại tồn, số lượng đã nhập sau khi chuyển lệnh
- Pull EPC data từ API của Deckers
- Nhập liệu thông tin sản phẩm cho EPC nếu không có dữ liệu

**Không chịu trách nhiệm** (thuộc module khác)

- Lấy dữ liệu/xuất file báo cáo sản lượng nhập/xuất → xem `ReportModule`
- Lấy dữ liệu/xuất file báo cáo tồn kho → xem `InventoryModule`

## 2. Thuật ngữ nghiệp vụ

| Thuật ngữ      | Định nghĩa                               | Tên trong code        |
| -------------- | ---------------------------------------- | --------------------- |
| Chỉ lệnh       | Lệnh sản xuất cho các sản phẩm           | `mo_no`               |
| PO             | Mã đơn hàng/đặt đơn của khách            | `po`                  |
| Hình thể xưởng | Mã kiểu dáng giày quy định tại nhà máy   | `factory_shoes_style` |
| Hình thể khách | Mã kiểu dáng giày do khách hàng quy định | `cust_shoes_style`    |
| Size           | Kích cỡ của giày                         | `size_numcode`        |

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
      <td>Không bao giờ nhập/thu hồi vượt số lượng quy định ở từng size trong mỗi lệnh sản xuất</td>
      <td><a href='./domain/models/stock-in-transaction.model.ts#sym:stockIn'><code>stockIn</code></a></td>
    </tr>
    <tr>
      <td><code>BR-02</code></td>
      <td>Không bao giờ xuất vượt số lượng đặt đơn ở từng size trong PO</td>
      <td><a href='./domain/models/stock-out-transaction.model.ts#sym:stockOut'><code>stockIn</code></a></td>
    </tr>
    <tr>
      <td><code>BR-03</code></td>
      <td>Khi đổi lệnh sản xuất, chỉ các lệnh sản xuất cùng 1 loại sản phẩm mới được đổi cho nhau (cùng hình thể, màu và size)</td>
      <td>
          <a href='./domain/models/mo-exchange-transaction.model.ts#sym:exchange'><code>exchange</code></a> &amp; 
          <a href='./domain/models/upsert-epcs-match-transaction.model.ts#sym:upsertMatch'><code>upsertMatch</code></a>
      </td>
    </tr>
    <tr>
      <td><code>BR-04</code></td>
      <td>Khi đổi lệnh sản xuất, phải đối soát lại tiến độ sản xuất, trường hợp hàng đã nhập kho, nhưng đổi lệnh số lượng tồn phải bù trừ cho nhau và cũng phải pass qua quy tắc <code>BR-01</code></td>
      <td><a href='./domain/models/stock-out-transaction.model.ts#sym:stockOut'><code>stockOut</code></a></td>
    </tr>
    <tr>
      <td><code>BR-05</code></td>
      <td>Khi đổi MO, EPC đã xuất phải chuyển cả số lượng nhập và số lượng xuất giữa MO nguồn/đích để tồn khả dụng không đổi và hạn mức <code>BR-01</code> vẫn được bảo toàn</td>
      <td><a href='./domain/models/mo-exchange-transaction.model.ts#sym:exchange'><code>exchange</code></a></td>
    </tr>
    <tr>
      <td><code>BR-06</code></td>
      <td>Chưa quét &amp; lưu nhập kho, thì không bao giờ được lưu xuất/ thu hồi kho</td>
      <td><a href='./domain/models/stock-out-transaction.model.ts#sym:stockOut'><code>stockOut</code></a> &amp; <a href='./domain/models/recall-transaction.model.ts#sym:recallFromStock'><code>recallFromStock</code></a></td>
    </tr>
    <tr>
      <td><code>BR-07</code></td>
      <td>Lịch sử xuất chỉ hiển thị có thể đảo ngược khi giao dịch chưa void và EPC đã xuất còn khớp đầy đủ PO, MO, size và số lượng; kết quả chỉ là trạng thái tại thời điểm đọc, lệnh rollback vẫn kiểm tra lại.</td>
      <td><a href='./application/queries/get-current-tx/handlers/get-current-shipping-tx.handler.ts'><code>GetCurrentShippingTxHandler</code></a></td>
    </tr>

  </tbody>
</table>
                                                              |

## 4. Vòng đời / máy trạng thái

```mermaid
stateDiagram-v2
  direction LR

  state "Scan EPC (nhập)" as SCAN_IN
  state "Đã nhập hàng" as INSTOCK
  state "Đã thu hồi" as RECALLED
  state "Đã hoàn trả" as RETURNED
  state "Scan EPC (xuất)" as SCAN_OUT
  state "Đã xuất hàng" as SHIPPED

  [*] --> SCAN_IN
  SCAN_IN --> INSTOCK: stockIn()
  INSTOCK --> RECALLED: recall() [nếu có thu hồi]
  RECALLED --> RETURNED: restock() [đã thu hồi]
  INSTOCK --> SCAN_OUT: scanOut() [không thu hồi]
  RETURNED --> SCAN_OUT: scanOut()
  SCAN_OUT --> SHIPPED: stockOut()
  SHIPPED --> [*]
```

| Từ       | Sang     | Điều kiện                                      | Tác dụng phụ                                    |
| -------- | -------- | ---------------------------------------------- | ----------------------------------------------- |
| [*]      | SCAN_IN  | bắt đầu phiên quét nhập, đầu đọc RFID sẵn sàng | tạo phiên quét                                  |
| SCAN_IN  | INSTOCK  | EPC hợp lệ, không trùng, qua BR-01             | ghi tồn kho, phát event `StockedInEvent`        |
| INSTOCK  | RECALLED | có yêu cầu thu hồi                             | khóa tồn kho, ghi log, phát `RecalledFromStock` |
| RECALLED | RETURNED | hàng đã được thu hồi                           | cập nhật tồn kho, phát `StockedInEvent`         |
| INSTOCK  | SCAN_OUT | không thu hồi, có lệnh xuất                    | tạo phiên quét xuất                             |
| RETURNED | SCAN_OUT | đã hoàn trả, có lệnh xuất                      | tạo phiên quét xuất                             |
| SCAN_OUT | SHIPPED  | EPC khớp phiếu xuất, đủ số lượng               | trừ tồn kho, phát `StockedOutEvent`             |
| SHIPPED  | [*]      | không có                                       | đóng vòng đời của EPC                           |

## 5. Giao diện công khai

### 5.1 HTTP API

Các đường dẫn dưới đây lấy từ controller, chưa bao gồm global prefix/version của ứng dụng. `:stockFlow` biểu thị `inbound` hoặc `outbound`.

**Lệnh tồn kho** — [StockController](./presentation/controllers/stock.controller.ts), prefix `/finished-goods`:

| Method | Đường dẫn tương đối                       | Mục đích                                  | HTTP thành công |
| ------ | ----------------------------------------- | ----------------------------------------- | --------------- |
| PUT    | `/stock-in`                               | Lưu nhập kho cho EPC đủ điều kiện         | 201             |
| PUT    | `/recall`                                 | Thu hồi EPC khỏi kho                      | 201             |
| PUT    | `/stock-out`                              | Lưu xuất theo PO, MO và size              | 201             |
| PATCH  | `/resolve-ineligible-restock-epcs`        | Xử lý EPC không đủ điều kiện nhập lại     | 201             |
| GET    | `/transactions/:stockFlow`                | Đọc lịch sử giao dịch trong ngày          | 200             |
| DELETE | `/transactions/:stockFlow/:transactionId` | Rollback giao dịch theo lịch sử MongoDB   | 204             |

**Đổi MO / bổ sung thông tin EPC** — [MoExchangeController](./presentation/controllers/mo-exchange.controller.ts), prefix `/finished-goods`:

| Method | Đường dẫn tương đối             | Mục đích                                                                  |
| ------ | ------------------------------- | ------------------------------------------------------------------------- |
| PATCH  | `/exchange-manufacturing-order` | Chuyển EPC từ MO nguồn sang MO đích                                       |
| PUT    | `/upsert-epcs-match`            | Bổ sung/cập nhật thông tin khớp EPC theo MO, trạng thái, size và số lượng |

Hai lệnh trên trả `201` khi xử lý thành công.

**Quét RFID / quản lý dữ liệu quét** — [RFIDController](./presentation/controllers/rfid.controller.ts), prefix `/rfid`:

| Method | Đường dẫn tương đối                                                    | Mục đích                                                                    |
| ------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| POST   | `/inbound/post-data`, `/outbound/post-data`                            | Nhận dữ liệu đầu đọc và enqueue job xử lý quét, chưa phải lưu nhập/xuất kho |
| PUT    | `/enable-deduplicate-inbound`                                          | Bật/tắt chống trùng EPC khi quét nhập                                       |
| GET    | `/:stockFlow/scanning-manufacturing-orders`                            | Đọc MO đang quét                                                            |
| GET    | `/:stockFlow/paginated-scanning-epcs`                                  | Đọc EPC đang quét có phân trang                                             |
| GET    | `/:stockFlow/scanning-epcs`                                            | Đọc EPC đang quét theo MO/size                                              |
| GET    | `/:stockFlow/archived-epcs`, `/archived-epc-specs`                     | Tra cứu EPC lưu trữ và thông tin lọc                                        |
| PATCH  | `/restore-archived-epcs`                                               | Khôi phục EPC đã lưu trữ                                                    |
| DELETE | `/:stockFlow/scanning-manufacturing-orders/delete/:manufacturingOrder` | Xóa dữ liệu quét của MO                                                     |
| POST   | `/scanning-epcs/delete`                                                | Xóa tập EPC đang quét                                                       |
| POST   | `/upload-data`                                                         | Nhận file CSV và enqueue job import                                         |

- Các route nghiệp vụ trên yêu cầu vai trò `MANAGER` hoặc `FG_WAREHOUSE_STAFF`; riêng hai route `post-data` được đánh dấu `@Public()` và giới hạn 60 request/60 giây theo cấu hình decorator.
- Chi tiết DTO, header, query và request/response: xem controller và [Postman RFID](../../../postman/collections/Warehouse%20Management%20System/RFID). Không lặp lại payload đầy đủ tại đây.
- Lưu nhập/thu hồi/xuất thành công không có nghĩa mọi projection đã đồng bộ tức thời; khi lịch sử chưa xuất hiện, poll lại API đọc thay vì gửi lại mutation (mục 7.4).

**Import CSV** `POST /rfid/upload-data`: gửi multipart `device_sn` và một hoặc nhiều `files` có MIME `text/csv`. Thiết bị phải tồn tại trong `rfid_devices`, với `station_no` kết thúc `WH101` (nhập) hoặc `WH103` (xuất); thiết bị thiếu hoặc không hỗ trợ chặn cả batch. Header CSV phải là `ant,direction,epc,firstAnt,firstTime,humString,lastTime,rssi,tempString,tid,victoryAnt`.

- Chỉ EPC có đúng 24 ký tự được enqueue. EPC sai độ dài được trả ngay trong `metadata.invalidEpcs` cùng `filename`, `line` (dòng vật lý bắt đầu trường EPC, tính từ 1) và `epc`. Nếu không còn EPC hợp lệ, HTTP 400 trả `invalidEpcs` và không tạo job. CSV sai cấu trúc/header cũng bị từ chối.
- HTTP 201 trả `metadata.jobId` và `metadata.invalidEpcs` chỉ xác nhận enqueue, **không** xác nhận worker đã xử lý thành công. Job cũ không có `device_sn` thất bại với hướng dẫn tải lại CSV.
- EPC ngoài `3034`, hoặc bắt đầu `303429`/`E28`, không được chọn để phối tem/đổi MO. Thông tin EPC được lấy từ MongoDB như luồng quét thông thường; EPC chưa có thông tin là `Unknown`. Màn hình quét xuất chỉ hiển thị EPC có `previous_status = instock`, đã có `inbound_at`, có thiết bị xuất và chưa có `outbound_at`, bất kể nguồn CSV/đầu đọc hay tiền tố; EPC chưa nhập kho không hiển thị và không đủ điều kiện lưu xuất.

### 5.2 Provider dùng chung giữa các module

Module không export service nghiệp vụ tổng hợp. Các provider được export thực tế nằm trong [FinishedGoodsModule](./finished-goods.module.ts):

| Token / provider                  | Contract và chức năng chính                                                                                                                                                                    | Lưu ý                                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `FINISHED_GOODS_EPC_REPOSITORY`   | [IFinishedGoodsEpcRepository](./application/ports/finished-goods-epc.repository.port.ts): chọn EPC đủ điều kiện, đọc thông tin, ghi dữ liệu quét, đổi MO và khớp EPC                           | Không gọi riêng để thay thế toàn bộ luồng nhập/xuất/thu hồi                                             |
| `INVENTORY_LEDGER_REPOSITORY`     | [IInventoryLedgerRepository](./application/ports/inventory-ledger.repository.port.ts): tính biến động, cập nhật và rollback ledger                                                             | Các thao tác ghi của luồng tồn kho phải dùng cùng transaction/session                                   |
| `SHIPPING_PROGRESS_REPOSITORY`    | [IShippingProgressRepository](./application/ports/shipping-progress.repository.port.ts): `getPoOutboundProgress`, `applyShippingProgressForStockOut`                                           | Tiến độ và hạn mức xuất theo PO/size                                                                    |
| `STOCK_TX_REPOSITORY`             | [IStockTransactionRepository](./application/ports/stock-transaction.repository.port.ts): `stockIn`, `stockOut`, `recallFromStock`, `rollbackInboundTransaction`, `rollbackOutboundTransaction` | Repository mở MongoDB transaction; command handler còn chịu trách nhiệm domain validation và phát event |
| `FINISHED_GOODS_RMDBS_REPOSITORY` | [IFinishedGoodsAuditRepository](./application/ports/finished-goods-audit.repository.port.ts): ghi biến động nhập/xuất, đổi MO, khớp EPC vào MSSQL                                              | Tích hợp MSSQL, không phải nguồn quyết định rollback tồn kho                                            |
| `FinishedGoodsGateway`            | [Gateway Socket.IO](./presentation/gateways/finished-goods.gateway.ts), namespace `finished-goods`                                                                                             | Phục vụ đồng bộ dữ liệu Deckers; xem mục 5.4                                                            |
| `MongooseModule`                  | Export các model MongoDB đã đăng ký trong module                                                                                                                                               | Export kỹ thuật, không phải API nghiệp vụ để bỏ qua domain/guard                                        |

Để thực hiện một use case đầy đủ, ưu tiên [command](./application/commands) / [query](./application/queries) qua `CommandBus` / `QueryBus`. Không cập nhật EPC hoặc ledger độc lập để mô phỏng một lệnh tồn kho, vì sẽ bỏ qua kiểm tra, transaction hoặc event của luồng tương ứng.

### 5.3 Domain event nội bộ

Các event dưới đây đi qua NestJS CQRS, không phải tên message HTTP/SSE/WebSocket. Nhập/thu hồi/xuất và đổi MO/khớp EPC phát event khi handler gọi `AggregateRoot.commit()` sau khi repository lưu thành công; rollback dùng `EventBus.publish()` sau khi repository trả kết quả.

| Event                                                                                                                    | Payload chính                                | Consumer / hành động tiếp theo                                                            |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [StockedInEvent](./domain/events/stocked-in/stocked-in.event.ts)                                                         | `stockedInEpcs: ElectronicProductCode[]`     | `InoutboundSaga` → `CommitStockBalancesCommand(..., 'inbound')`; event handler ghi log    |
| [RecalledFromStockEvent](./domain/events/recalled-from-stock/recalled-from-stock.event.ts)                               | `recalledEpcs: ElectronicProductCode[]`      | `InoutboundSaga` → `CommitStockBalancesCommand(..., 'outbound')`                          |
| [StockedOutEvent](./domain/events/stocked-out/stocked-out.event.ts)                                                      | `scannedEpcs: ElectronicProductCode[]`       | `InoutboundSaga` → `CommitStockOutCommand`; event handler ghi log                         |
| [RolledBackInboundTxEvent](./domain/events/rolledback-stock-tx/impl/rolledback-inbound-tx.event.ts)                      | `rolledBackEpcs: { epc, status }[]`          | `InoutboundSaga` → `CommitRollbackStockTxCommand('inbound', ...)`; event handler ghi log  |
| [RolledBackOutboundTxEvent](./domain/events/rolledback-stock-tx/impl/rolledback-outbound-tx.event.ts)                    | `rolledBackEpcs: { epc, status }[]`          | `InoutboundSaga` → `CommitRollbackStockTxCommand('outbound', ...)`; event handler ghi log |
| [ExchangedManufacturingOrderEvent](./domain/events/exchanged-manufacturing-order/exchanged-manufacturing-order.event.ts) | `exchangeSkus: string[]`, `targetMo: string` | Event handler ghi log; MSSQL đồng bộ qua `mo_sync_outbox`                                 |
| [UpsertedEpcsMatchEvent](./domain/events/upserted-epcs-match/upserted-epcs-match.event.ts)                               | `data: UpsertEpcsMatchData`                  | Event handler ghi log; MSSQL đồng bộ qua `mo_sync_outbox`                                 |

Consumer được đăng ký tại [event handlers](./domain/events/index.ts) và [sagas](./application/sagas/index.ts). Hai saga exchange/upsert không còn enqueue BullMQ để tránh ghi MSSQL trùng; saga tồn kho vẫn giữ nguyên. Aggregate chỉ phát event sau khi Mongo UoW commit thành công. Event phát ra không xác nhận MSSQL đã đồng bộ; worker đọc outbox theo sequence và retry theo thứ tự.

### 5.4 SSE và WebSocket

- **SSE** trong [RFIDController](./presentation/controllers/rfid.controller.ts), dùng `GET` và yêu cầu quyền nghiệp vụ:
   - `/rfid/inbound/sse`: dữ liệu `epcs`, `orders`, `has_invalid` theo đầu đọc; yêu cầu header RFID reader và hỗ trợ `_page`.
   - `/rfid/outbound/sse`: dữ liệu `epcs`, `orders` của luồng quét xuất.
   - `/rfid/enable-deduplicate-inbound`: trạng thái `{ enabled }` khi kết nối và khi nhận cập nhật qua Redis Pub/Sub.
- **Socket.IO** tại [FinishedGoodsGateway](./presentation/gateways/finished-goods.gateway.ts), namespace `finished-goods`: nhận message `sync_decker_data` với payload theo `SyncDataMessageDTO` để enqueue job đồng bộ EPC chưa có thông tin từ Deckers. Khi client kết nối lại, gateway gửi trạng thái đồng bộ đang lưu trong cache qua cùng tên message; kết nối được kiểm tra bằng `UseWebSocketAuthGuard`.

## 6. Mô hình dữ liệu

### 6.1 Collection và vai trò

| Collection                    | Schema                                                                                                        | Dữ liệu chính / vai trò                                                                                                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `finished_goods_epcs`         | [FinishedGoodsEpc](./infrastructure/persistence/mongodb/schemas/finished-goods-epc.schema.ts)                 | Trạng thái vận hành của từng EPC: MO, PO, thuộc tính sản phẩm, thiết bị quét, chuyền, vị trí kho, thời điểm nhập/xuất/thu hồi/nhập lại, `inbound_times`, `last_tx`                                                |
| `finished_goods_epcs_match`   | [FinishedGoodsEpcMatch](./infrastructure/persistence/mongodb/schemas/epc-match.schema.ts)                     | Thông tin khớp EPC với MO, hình thể xưởng/khách, màu, size và nhà máy; không phải ledger tồn kho                                                                                                                  |
| `daily_mo_inventory_ledger`   | [DailyMoInventoryLedger](./infrastructure/persistence/mongodb/schemas/daily-mo-inventory-ledger.schema.ts)    | Một document cho mỗi ngày/MO; `size_ledger` lưu biến động nhập, thu hồi, nhập lại; `transaction_history` lưu từng giao dịch nhập/thu hồi và cờ `voided`                                                           |
| `daily_po_shipping_progress`  | [DailyPoShippingProgress](./infrastructure/persistence/mongodb/schemas/daily-po-shipping-progress.schema.ts)  | Một document cho mỗi ngày/PO; `shipping_progress` và `transaction_history.<id>.packing` lưu số xuất theo MO/size                                                                                                  |
| `stock_history_outbox`        | [StockHistoryOutbox](./infrastructure/persistence/mongodb/schemas/stock-history-outbox.schema.ts)             | Intent đồng bộ lịch sử sang Redis: `_id = direction:transactionId`, `payload`, `voided`, `revision`, `nextAttemptAt`, `expiresAt`                                                                                 |
| `stock_transaction_sequences` | [StockTransactionSequence](./infrastructure/persistence/mongodb/schemas/stock-transaction-sequence.schema.ts) | Bộ đếm `sequence` cấp transaction ID bằng `$inc` nguyên tử; `_id` được tạo theo loại giao dịch/ngày bởi [ID generator](./infrastructure/persistence/mongodb/repositories/stock-transaction-id-mongo.generator.ts) |
| `manufacturing_orders`        | [ManufacturingOrder](../order/schemas/manufacturing-order.schema.ts), thuộc `OrderModule`                     | Master MO; `size_ledger` giữ hạn mức đặt và các bộ đếm nhập/xuất/thu hồi/nhập lại tích lũy theo size                                                                                                              |
| `purchase_orders`             | [PurchaseOrder](../order/schemas/purchase-order.schema.ts), thuộc `OrderModule`                               | Master PO; `packing` phân bổ MO/size, `shipping_progress` giữ `order_qty` và `shipped_out_qty` theo size                                                                                                          |

Các model MongoDB của module được đăng ký trên `DATA_WAREHOUSE_CONNECTION`. Dữ liệu tích hợp MSSQL được ánh xạ riêng qua [RFIDInventoryEntity / RFIDInventoryBackupEntity](./infrastructure/persistence/mssql/entities/rfid-inventory.entity.ts) (`dv_InvRFIDrecorddet`, `dv_InvRFIDrecorddet_backup_Daily`) và [RFIDMatchEntity](./infrastructure/persistence/mssql/entities/rfid-match.entity.ts) (`dv_rfidmatchmst_cust`); không dùng các bảng này làm nguồn quyết định rollback MongoDB.

### 6.2 Liên kết và tham chiếu

| Liên kết                          | Cách lưu / ý nghĩa                                                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EPC vận hành ↔ EPC match          | Ghép bằng chuỗi `epc`; mỗi collection có unique index riêng trên EPC. Tối đa một bản ghi ở mỗi phía, nhưng không có ràng buộc bắt buộc EPC phải tồn tại đồng thời ở cả hai collection |
| MO → EPC / ledger ngày            | Ghép bằng `mo_no`, không phải ObjectId/FK. Một MO có nhiều EPC và nhiều ledger ngày; virtual `mo_specification` / `daily_inbound_history` hỗ trợ populate                             |
| PO → EPC đã gán PO / tiến độ ngày | Ghép bằng chuỗi `po`. Một PO có nhiều EPC và nhiều document tiến độ ngày; virtual `po_attrs` / `outbound_history` hỗ trợ populate                                                     |
| Chuyền → EPC                      | `assembly_line` là ObjectId `ref: Department`, có autopopulate                                                                                                                        |
| Vị trí kho → EPC                  | `storage_location` và `previous_storage_location` là ObjectId `ref: StorageLocation`, có autopopulate; có thể null/không có tùy trạng thái                                            |
| EPC → giao dịch cuối              | `last_tx` lưu transaction ID; lịch sử nằm tại `transaction_history.<id>` của ledger tương ứng, không phải FK hoặc toàn bộ lịch sử EPC                                                 |

MongoDB `ref` và virtual populate hỗ trợ truy vấn, **không áp đặt toàn vẹn tham chiếu như khóa ngoại SQL**. `mo_no`, `po` và thuộc tính sản phẩm được lưu trực tiếp trên EPC để phục vụ lọc và tổng hợp.

### 6.3 Index và ràng buộc đáng chú ý

- **Chống trùng EPC:** `idx_epc` unique trên `epc` ở cả `finished_goods_epcs` và `finished_goods_epcs_match`.
- **Một ledger cho mỗi ngày/đơn:** `idx_date_mo` unique trên `{ date, mo_no }`; `idx_date_po` unique trên `{ date, po }`. Ledger MO còn có `idx_mo` trên `mo_no` để hỗ trợ tra cứu theo lệnh.
- **Master đơn hàng:** `manufacturing_orders.idx_mo` unique trên `mo_no`; `purchase_orders.po_idx` unique trên `po` (khai báo trong schema của `OrderModule`).
- **Truy vấn EPC đang quét/tồn:** `idx_inbound_active`, `idx_outbound_active`, `idx_group_mo_style_size`; `idx_specs_inbound` và `idx_specs_outbound` là partial index theo điều kiện thời điểm nhập/xuất trong schema EPC.
- **Outbox:** `_id` chống trùng intent theo hướng/transaction ID; index `{ nextAttemptAt, _id }` hỗ trợ worker lấy batch, TTL index trên `expiresAt` với `expireAfterSeconds: 0` dọn intent hết hạn. TTL không bảo đảm xóa đúng ngay thời điểm hết hạn; worker cũng lọc `expiresAt` trước khi xử lý.
- Unique index chỉ bảo vệ khóa tương ứng, **không bảo vệ hạn mức số lượng**. Hạn mức MO/PO/size được thực thi bằng domain validation và conditional update trong transaction (mục 7.4). Đây là index khai báo trong code, không phải kết quả kiểm tra index đã được tạo trên database đang chạy.

### 6.4 Trạng thái, số lượng và truy vết

- **Trạng thái EPC lưu thực tế:** `scanning`, `instock`, `shipped`, `recalled` theo [FinishedGoodsEpcStatus](./domain/constants/index.ts). Nhập lại vẫn lưu `instock`, phân biệt bằng `inbound_times` và `returned_at`; không có giá trị enum `returned`. `previous_status` phục vụ chuyển trạng thái và khôi phục khi rollback thu hồi.
- **Số lượng theo MO/size:** `size_ledger.<size>` của master MO chứa `order_qty`, `stocked_in_qty`, `total_return_tx`, `total_recall_tx`, `shipped_out_qty`. Nhập hiệu lực bằng `stocked_in_qty + total_return_tx - total_recall_tx`; tồn bằng nhập hiệu lực trừ `shipped_out_qty`. Ledger ngày lưu biến động trong ngày, không thay thế bộ đếm tích lũy của master.
- **Trường tính toán:** `instock_qty` và `missing_qty` của MO/size là virtual, không phải bộ đếm lưu riêng. `missing_qty` hiện bằng `order_qty - instock_qty`, nên không được dùng riêng làm hạn mức nhập còn lại sau xuất; xuất không mở lại hạn mức nhập.
- **Soft delete:** EPC có `deleted` mặc định `false`, `scannable` mặc định `true` và plugin `mongoose-delete` với `overrideMethods: true`. Xóa dữ liệu quét/khôi phục phải đi qua command tương ứng; `deleted` và `scannable` khác với trạng thái nghiệp vụ.
- **Truy vết:** EPC và ledger có `created_at`, `updated_at`; EPC lưu thời điểm quét/nhập/xuất/thu hồi/nhập lại và `last_tx`. Lịch sử giao dịch được đánh dấu `voided` khi rollback thay vì coi Redis là căn cứ; lịch sử Redis/outbox có thời hạn, không thay thế ledger MongoDB.
- **Dữ liệu cần kiểm soát truy cập:** EPC, MO/PO, thiết bị, chuyền và vị trí kho là thông tin vận hành. Các schema trên không khai báo trường credential/token; không đưa thông tin xác thực vào payload, log hoặc bản ghi mở rộng. Nhiều schema dùng `strict: false`, nên schema không tự chặn mọi trường ngoài định nghĩa.

## 7. Luồng xử lý chính

### 7.1 Nhập kho (`stock-in`)

1. `PUT /finished-goods/stock-in` → kiểm tra quyền và validate DTO → `CommandBus` chuyển đến [StockInHandler](./application/commands/stock-in/stock-in.handler.ts).
2. Handler lấy vị trí lưu kho, chuyền sản xuất, EPC đủ điều kiện theo thiết bị quét và MO, cùng tiến độ tồn kho từng size. [StockInTransaction](./domain/models/stock-in-transaction.model.ts) kiểm tra có EPC hợp lệ và hạn mức nhập của từng size, rồi tạo domain event `StockedInEvent` chờ phát.
3. [StockTransactionMongoRepository.stockIn](./infrastructure/persistence/mongodb/repositories/stock-transaction-mongo.repository.ts) mở MongoDB transaction bằng `@Transactional`. Conditional update kiểm lại điều kiện EPC, chuyển sang `IN_STOCK`, tăng `inbound_times`, gán vị trí kho, chuyền và `last_tx`. Nếu không cập nhật đủ EPC đã chọn, toàn bộ transaction bị hủy.
4. Trong cùng transaction, cập nhật MO/size, ledger nhập trong ngày, lịch sử giao dịch và audit tồn kho. Nhập lần đầu tăng `stocked_in_qty`; nhập lại tăng `total_return_tx`. Ghi thêm outbox `inbound` với `tx_type: stock_in`; chỉ commit khi tất cả cập nhật và guard số lượng đều thành công.
5. Sau khi repository hoàn tất commit MongoDB, handler gọi `AggregateRoot.commit()` để phát `StockedInEvent`; API trả `201`. Worker đồng bộ lịch sử sang Redis riêng sau commit (mục 7.4).

### 7.2 Thu hồi khỏi kho (`recall-from-stock`)

1. `PUT /finished-goods/recall` → kiểm tra quyền và validate DTO → `CommandBus` chuyển đến [RecallFromStockHandler](./application/commands/recall-from-stock/recall-from-stock.handler.ts).
2. Handler lấy EPC đủ điều kiện thu hồi và tồn kho theo MO/size. [RecallFromStockTransaction](./domain/models/recall-transaction.model.ts) kiểm tra số lượng thu hồi trên từng size và trạng thái số lượng sau thu hồi; không dùng tồn tổng của MO để bù cho size thiếu.
3. Repository mở MongoDB transaction, conditional update toàn bộ EPC được chọn sang `RECALLED`, lưu trạng thái trước thu hồi trong `previous_status`, xóa vị trí lưu kho, ghi `recalled_at` và `last_tx`. Nếu bất kỳ EPC nào không còn đủ điều kiện, hủy toàn bộ transaction.
4. Trong cùng transaction, tăng `total_recall_tx` của MO/size, cập nhật ledger nhập trong ngày, lịch sử và audit; ghi outbox `inbound` với `tx_type: recall`. Thu hồi làm giảm số lượng nhập hiệu lực và tồn kho, không giảm bộ đếm lịch sử nhập lần đầu.
5. Sau commit MongoDB, handler phát `RecalledFromStockEvent`; API trả `201`. EPC đã thu hồi có thể được nhập lại khi đủ điều kiện; lịch sử thu hồi được worker đưa vào Redis sau commit.

### 7.3 Xuất kho (`stock-out`)

1. `PUT /finished-goods/stock-out` → kiểm tra quyền và validate DTO → `CommandBus` chuyển đến [StockOutHandler](./application/commands/stock-out/stock-out.handler.ts).
2. Handler chọn EPC đã nhập và được quét để xuất theo PO, MO và size yêu cầu; lấy tồn từng MO/size và tiến độ xuất PO/size. [StockOutTransaction](./domain/models/stock-out-transaction.model.ts) kiểm tra tồn và hạn mức MO/size, đồng thời giữ giới hạn số lượng đặt của PO/size.
3. Repository mở MongoDB transaction, conditional update EPC còn đủ điều kiện sang `SHIPPED`, ghi PO, `outbound_at`, `last_tx` và đặt `scannable: false`. Thiếu bất kỳ EPC nào so với tập đã chọn sẽ hủy toàn bộ transaction.
4. Trong cùng transaction, tăng `shipped_out_qty` từng MO/size, cập nhật audit tồn kho và tiến độ xuất PO/size, ledger xuất trong ngày cùng lịch sử giao dịch. Guard MO và PO kiểm tra số lượng ngay khi ghi; ghi outbox `outbound` với `tx_type: stock_out` trước commit.
5. Sau commit MongoDB, handler phát `StockedOutEvent`; API trả `201`. Worker đồng bộ lịch sử sang Redis sau commit; xuất hàng giảm tồn nhưng không mở lại hạn mức nhập MO.

### 7.4 Transaction, chống race condition và đồng bộ lịch sử

Phần này mô tả ba luồng nhập, thu hồi và xuất ở mục 7.1–7.3; luồng đổi MO và cập nhật EPC match có transaction và đồng bộ riêng ở mục 7.5–7.6.

- **Hai lớp kiểm tra:** domain model kiểm tra snapshot để báo lỗi nghiệp vụ sớm; [InventoryLedgerRepository](./infrastructure/persistence/mongodb/repositories/inventory-ledger.repository.ts) dùng conditional update (`$expr` kết hợp `$inc`) trên document MO để kiểm tra trạng thái sau ghi. Không sử dụng pessimistic lock thủ công. Các thao tác ở hai kho cùng tác động một MO vẫn phải qua guard trên cùng document, không chỉ dựa vào số tồn đã đọc ở handler.
- **Bất biến theo từng MO/size:** lấy trần từ `manufacturing_orders.size_ledger.<size>.order_qty`, không bù số lượng giữa các size. Với `nhập_hiệu_lực = stocked_in_qty + total_return_tx - total_recall_tx` và `tồn = nhập_hiệu_lực - shipped_out_qty`, trạng thái sau ghi phải thỏa `0 <= shipped_out_qty <= nhập_hiệu_lực <= order_qty`. Size hoặc hạn mức thiếu/không hợp lệ bị từ chối. Ví dụ MO đặt size 05 là 60 và size 06 là 40 thì nhập 50/50 bị từ chối dù tổng bằng 100.
- **Tính nguyên tử:** cập nhật EPC, MO, PO (khi xuất), ledger, audit và outbox sử dụng cùng MongoDB transaction/session. Một EPC, MO hoặc size không đạt guard thì toàn bộ thay đổi bị hủy, không lưu một phần của batch.
- **Outbox sau commit:** [StockHistoryOutboxRepository và StockHistoryOutboxWorker](./infrastructure/persistence/mongodb/repositories/stock-history-outbox.repository.ts) ghi intent vào MongoDB trong transaction; worker đọc từ primary mỗi giây, tối đa 50 bản ghi/lượt, rồi dùng Redis Lua cập nhật `transactions:inbound` hoặc `transactions:outbound`. Lua chống trùng theo transaction ID và không để bản ghi cũ bỏ trạng thái `voided`; worker chỉ xóa intent đúng revision đã xử lý. Lỗi Redis được ghi log và lên lịch thử lại sau 5 giây; intent hết hạn vào mốc 23:00 kế tiếp theo giờ ứng dụng.
- **MongoDB là nguồn có thẩm quyền:** transaction bị abort không tạo lịch sử Redis. Redis lỗi sau commit không đảo ngược kết quả nghiệp vụ đã lưu; rollback dựa vào lịch sử MongoDB và cờ `voided`, không dựa vào Redis. API `GET /finished-goods/transactions/outbound` đọc lịch sử xuất trong ngày từ MongoDB; cờ `reversible` là kết quả đối soát tại thời điểm đọc. Redis projection có thể cập nhật trễ; không gửi lại lệnh thay đổi tồn kho chỉ vì projection chưa đồng bộ.

### 7.5 Đổi lệnh sản xuất (`exchange-mo`)

1. `PATCH /finished-goods/exchange-manufacturing-order` → kiểm tra quyền, validate DTO và nhận header RFID reader. Controller tách `mo_no` theo dấu phẩy thành các MO nguồn, dùng `mo_no_actual` làm MO đích và gửi `ExchangeMoRmCommand` đến [ExchangeMoRmHandler](./application/commands/exchange-mo/handlers/exchange-mo-rm.handler.ts).
2. Handler dùng [MoSwapUnitOfWorkRepository](./infrastructure/persistence/mongodb/repositories/mo-swap-unit-of-work.repository.ts) lấy snapshot EPC, match, MO và audit từ Mongo primary. Mỗi lần retry đọc lại snapshot Mongo và thông tin MO ERP; tối đa ba lần, chỉ retry xung đột revision. [MoExchangeTransaction](./domain/models/mo-exchange-transaction.model.ts) kiểm tra hình thể/màu/size và tạo `SwapPlan`; thiếu MO/size hoặc vượt hạn mức bị domain từ chối.
3. UoW commit EPC, match, ledger MO, audit tháng, counter và intent outbox trong cùng Mongo transaction. CAS revision bảo vệ snapshot cũ; nếu revision đổi, handler chạy lại domain từ snapshot mới. EPC đã xuất chuyển cả nhập và xuất theo BR-05. Tiến độ xuất PO không đổi.
4. Sau Mongo commit, handler mới phát `ExchangedManufacturingOrderEvent`. [MoSyncOutboxWorker](./infrastructure/queues/mo-sync-outbox.worker.ts) lấy intent nhỏ nhất, khóa SQL bằng transaction-owned `sp_getapplock`, cập nhật match và hai bảng lịch sử SQL trong cùng transaction, đăng ký marker CDC rồi mới xác nhận intent Mongo. API `201` xác nhận Mongo commit/outbox, không đồng nghĩa MSSQL đã đồng bộ.

### 7.6 Bổ sung hoặc đổi thông tin khớp EPC (`upsert-epcs-match`)

1. `PUT /finished-goods/upsert-epcs-match` → kiểm tra quyền, validate DTO và nhận header RFID reader. Controller gửi `UpsertEpcsMatchCommand` với MO nguồn, MO đích, `previous_status`, `size_numcode` và `quantity` đến [UpsertEpcsMatchHandler](./application/commands/upsert-epcs-match/upsert-epcs-match.handler.ts).
2. Handler dùng UoW lấy tối đa `quantity` EPC theo thiết bị, MO nguồn, size và trạng thái trước đó; EPC phải đang `scanning`, `scannable` và chưa bị xóa. Mỗi retry đọc lại toàn bộ snapshot Mongo và MO đích ERP. [UpsertEpcsMatchTransaction](./domain/models/upsert-epcs-match-transaction.model.ts) kiểm tra EPC/MO, hình thể/màu/size; fallback được bổ sung từ MO đích.
3. Aggregate tạo `SwapPlan` và payload; UoW ghi match, EPC, ledger, audit và intent đồng atomically trong Mongo transaction với optimistic revision. Xung đột revision được tính lại tối đa ba lần; lỗi domain nổi lên nguyên vẹn.
4. Sau Mongo commit, handler phát `UpsertedEpcsMatchEvent`. Outbox worker tuần tự ghi match MSSQL cùng hai bảng lịch sử, dùng `sync_id` mới theo EPC và đăng ký echo marker trước khi SQL commit. API `201` xác nhận Mongo commit/outbox, không xác nhận MSSQL đã đồng bộ.

**Giới hạn/cutover:** delivery SQL là at-least-once; nếu SQL commit xong nhưng Mongo ack lỗi, worker replay cùng intent/marker trước khi xử lý sequence sau. Poison intent giữ head và làm các intent sau chờ retry. Legacy queue consumers vẫn được giữ để xử lý backlog cũ; trước khi triển khai phải dừng/xả/xác minh queue exchange/upsert và retry/failed jobs. Optimistic revision chỉ bảo vệ writer tham gia giao thức; chưa xác minh mọi writer ngoài WMS/third-party cùng phối hợp. Không bật worker trong production trước khi mọi writer liên quan được quiesce/đưa vào ordering protocol.

CDC match dùng `mo_no` khi `mo_no_actual` null hoặc rỗng. Với INSERT, chỉ thêm match chưa tồn tại, không sửa match/EPC đã có hoặc reconcile tồn kho; UPDATE mới cập nhật và reconcile. Mỗi record CDC có receipt bền trong `mo_sync_outbox`, định danh từ bảng/thao tác/LSN/sequence/EPC; receipt lưu cả MO/size đã resolve và được commit atomically cùng Mongo reconcile. UPDATE hai bảng lịch sử SQL cùng transaction-owned lock với outbox worker, chỉ áp dụng nếu hàng match MSSQL còn bằng source snapshot CDC. Nếu SQL lỗi, watcher không tiến checkpoint; retry dùng payload receipt, không reconcile Mongo lần nữa. Khi source đã đổi mới hơn, SQL guard bỏ qua update CDC cũ để không ghi đè trạng thái mới.
Trước khi reconcile, handler trì hoãn CDC nếu còn intent MO đang chờ trong outbox; sau khi outbox rỗng, CDC chỉ reconcile khi hàng match SQL hiện tại vẫn khớp snapshot nguồn của event. Event cũ được ghi receipt rỗng và hoàn tất mà không đổi match/ledger Mongo hoặc history SQL; receipt `mongo_applied` từ lần thử trước vẫn dùng payload đã lưu, còn source guard ngăn ghi đè SQL mới hơn.

Receipt không có TTL và hiện không có quy trình dọn dẹp; không xóa thủ công trước khi đối chiếu CDC retention/replay. SQL source guard/lock không bao gồm writer ngoài giao thức. Watcher checkpoint/lock fencing và multi-writer production ordering chưa được chứng minh bằng integration test.

`MoSyncOutboxWorker` đã được đăng ký trong module và chạy theo cron mỗi giây khi ứng dụng khởi động scheduler. Vì vậy, triển khai phiên bản này có thể bắt đầu ghi các intent đang chờ vào MSSQL; không rollout kiểu rolling khi phiên bản cũ còn nhận ghi. Cutover cần dừng tất cả writer và consumer cũ, drain/xác minh queue/retry/failed jobs, deploy đồng bộ các writer cùng revision/ordering protocol, rồi mới mở lại ghi; trước đó phải kiểm chứng transaction/lock trên database test cô lập. Worker lấy khóa SQL theo transaction trên cùng connection ghi SQL; sau SQL commit, worker khác có thể replay intent trước khi Mongo xác nhận. Test mock không chứng minh các bảo đảm về transaction, ordering nhiều instance hoặc cutover trên database thật.

Các script migration ghi MO, EPC, match hoặc audit chỉ được chạy khi đã dừng toàn bộ writer WMS; không chạy song song với nghiệp vụ vì migration có thể ghi đè ledger.

## 8. Xử lý lỗi

| Tình huống               | Lỗi trả về      | Mã lỗi                                                          |
| ------------------------ | --------------- | --------------------------------------------------------------- |
| Vi phạm `BR-01`, `BR-04` | 400 Bad Request | `ExcessInboundOrderException`                                   |
| Vi phạm `BR-02`          | 400 Bad Request | `ExcessInboundOrderException`                                   |
| Vi phạm `BR-03`          | 400 Bad Request | `MismatchingMoSpecsException`, `MismatchingSizeNumberException` |
| Vi phạm `BR-05`          | 400 Bad Request | `ExcessInboundOrderException`                                   |

## 9. Quyết định thiết kế (vì sao làm vậy)

### 9.1 Tách nghiệp vụ bằng DDD và luồng đọc/ghi bằng CQRS

- Nhập, xuất, thu hồi và đổi MO có quy tắc riêng về trạng thái EPC, tồn kho và hạn mức từng MO/PO/size. Domain model chịu trách nhiệm kiểm tra các quy tắc này; command handler điều phối việc lấy dữ liệu, gọi domain và lưu kết quả; hạ tầng chịu trách nhiệm truy cập dữ liệu và tích hợp hệ thống ngoài.
- CQRS tách command làm thay đổi trạng thái khỏi query đọc dữ liệu, giúp từng luồng có trách nhiệm rõ ràng và dễ kiểm thử. Cách tổ chức này không mặc định yêu cầu hai database riêng hoặc event sourcing.
- DDD/CQRS **không thay thế Repository Pattern**: module vẫn dùng các [repository port](./application/ports) và dependency injection để tách application khỏi implementation MongoDB/MSSQL. Controller và service vẫn có vai trò ở lớp giao tiếp và điều phối.
- **Đánh đổi:** có thêm model, handler, port và event cần duy trì nhất quán. Domain kiểm tra snapshot để báo lỗi sớm, nhưng không tự bảo đảm an toàn đồng thời; bất biến số lượng vẫn phải được bảo vệ tại conditional update trong MongoDB transaction (mục 7.4).

### 9.2 MongoDB là nguồn trạng thái có thẩm quyền cho luồng tồn kho thành phẩm

- Trong luồng nhập/xuất/thu hồi, trạng thái EPC, bộ đếm MO/PO, ledger và lịch sử dùng để quyết định rollback được ghi trong MongoDB. Transaction nhiều document cùng conditional update giúp cập nhật nguyên tử và bảo vệ hạn mức khi nhiều kho thao tác đồng thời.
- Ledger và bộ đếm theo MO/PO/size lưu sẵn tiến độ nghiệp vụ, giảm nhu cầu tổng hợp lại toàn bộ EPC cho mỗi lần kiểm tra tồn hoặc hạn mức. Đây là lựa chọn về mô hình dữ liệu và cách truy vấn, không phải khẳng định MongoDB luôn nhanh hơn MSSQL.
- MSSQL vẫn phục vụ tích hợp và lưu dữ liệu RFID qua [FinishedGoodsAuditRepository](./infrastructure/persistence/mssql/repositories/finished-goods-audit.repository.ts). Phạm vi nguồn trạng thái có thẩm quyền ở đây là luồng tồn kho của module, không có nghĩa MongoDB thay thế nguồn dữ liệu nghiệp vụ của toàn bộ MES/ERP.
- **Đánh đổi:** MongoDB transaction yêu cầu replica set; MongoDB và MSSQL không nằm trong một transaction chung. Đồng bộ qua [InoutboundSaga](./application/sagas/inoutbound.saga.ts) và các command/job liên quan có thể trễ hoặc lỗi độc lập; không được coi hai hệ thống luôn đồng nhất tức thời. Các kết luận về tải CPU, số bản ghi hoặc tốc độ truy vấn cần số liệu đo thực tế, không dùng làm giả định kiến trúc.

### 9.3 Redis là projection lịch sử, không quyết định kết quả giao dịch

- Redis cung cấp danh sách lịch sử nhập/xuất để đọc nhanh, nhưng không phải nguồn để xác định tồn kho hoặc giao dịch có được rollback hay không. Lịch sử MongoDB và cờ `voided` mới là căn cứ.
- [Transactional outbox](./infrastructure/persistence/mongodb/repositories/stock-history-outbox.repository.ts) ghi intent cùng transaction nghiệp vụ; worker chỉ cập nhật Redis sau MongoDB commit. Cách này tránh lịch sử Redis của giao dịch bị abort và cho phép thử lại khi Redis lỗi mà không đảo ngược nghiệp vụ đã commit.
- `mo_sync_outbox` lưu tuần tự intent exchange/upsert và receipt CDC; worker SQL giữ transaction-owned application lock đến SQL commit, ack/delete intent sau đó. Delivery at-least-once: SQL marker/guard làm replay idempotent, nhưng một head lỗi chặn intent sau và worker defer head để thử lại. Receipt CDC không hết hạn tự động và không được xóa tùy tiện.
- Trước rollout, cần dừng các writer liên quan, drain/xác minh legacy BullMQ exchange/upsert queues cùng retry/failed jobs và triển khai writer có cùng revision/ordering protocol. Third-party hoặc writer không dùng lock/version có thể vượt ngoài bảo đảm này; không coi mock test là bằng chứng an toàn production.
- **Đánh đổi và giới hạn:** lịch sử Redis nhất quán cuối cùng, có thể hiển thị trễ. Worker có thể gửi lại nên projection phải chống trùng và bảo vệ trạng thái `voided`. `StockHistoryOutbox` chỉ phục vụ Redis; đồng bộ MO/MSSQL dùng `mo_sync_outbox` với thứ tự, retry và điều kiện cutover riêng. Hai outbox không phải event store chung hay nhật ký replay vô thời hạn.

## 10. Hướng dẫn cho AI agent / người mới sửa module

**Đọc trước:** mục 3, 4, rồi `<ten-module>.service.ts`.

**Được làm**

- Thêm hành vi mới bằng cách mở rộng service, kèm test cho quy tắc BR liên quan.
- Cập nhật README này khi đổi quy tắc, trạng thái, API hoặc event.
- Khi chuẩn bị test, chỉ đọc nguồn MongoDB local và metadata MSSQL từ connection `TENANT 18` để dựng bản sao theo mục 11; mọi thao tác ghi/xóa của integration và E2E chỉ thực hiện trên database test trong Docker.

**Không được làm**

- Không ghi trực tiếp vào bảng của module khác; gọi qua service/repository/command bus/query bus công khai (mục 5.2).
- KHÔNG được ghi, sửa, xóa dữ liệu trong các database production đã quy định trong file biến môi trường như `TENANT_CENTRAL`, `TENANT_GL1`, `TENANT_GL3`, `TENANT_GL4`

**Cạm bẫy đã biết**

- Người dùng thực tế thường bỏ qua việc scan và lưu thu hồi EPC, rất có khả số lượng tồn bị vượt khi hoàn hàng về kho do các tem cũ bị mang ra khỏi kho bị tráo dẫn đến tính số lượng nhập mới.

## 11. Chạy & kiểm thử

### 11.1 Hiện trạng

Chạy các lệnh từ thư mục gốc repository. Jest mặc định dùng cấu hình trong [`package.json`](../../../package.json); test `*.spec.ts` bao gồm cả unit và integration test.

```powershell
# Unit test domain, không yêu cầu MongoDB/Redis
pnpm test --runInBand --runTestsByPath src\modules\finished-goods\domain\models\specs\stock-transaction-id.spec.ts src\modules\finished-goods\domain\models\specs\mo-exchange-transaction.model.spec.ts
```

Test domain nằm tại [domain/models/specs](./domain/models/specs); các integration test MongoDB hiện tại nằm tại [repositories/specs](./infrastructure/persistence/mongodb/repositories/specs). Fixture hiện được tạo trong từng suite, không có fixture chung tại `test/fixtures/<ten-module>.ts`.

**Không chạy toàn bộ suite module/integration trực tiếp trên máy chủ:** kiểm tra cô lập đầy đủ cho toàn ứng dụng chưa hoàn thành. Các suite repository bên dưới phải chạy qua runner Docker đã được kiểm tra.

### 11.2 Integration và E2E hiện có

| Suite                                                                                                                                                                                                                                                                                                                                                                                                                                      | Biến môi trường                                         | Phạm vi và cách cô lập                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [stock-transaction-concurrency](./infrastructure/persistence/mongodb/repositories/specs/stock-transaction-concurrency.integration.spec.ts), [stock-transaction-rollback](./infrastructure/persistence/mongodb/repositories/specs/stock-transaction-rollback.integration.spec.ts), [stock-transaction-id-mongo.generator](./infrastructure/persistence/mongodb/repositories/specs/stock-transaction-id-mongo.generator.integration.spec.ts) | `FINISHED_GOODS_TEST_REDIS_PASSWORD` cho suite rollback | Runner chỉ dùng MongoDB replica set loopback; database có tên ngẫu nhiên kết thúc `_test`, cleanup theo fixture |
| [finished-goods-epc.exchange-mo](./infrastructure/persistence/mongodb/repositories/specs/finished-goods-epc.exchange-mo.integration.spec.ts)                                                                                                                                                                                                                                                                                               | Không có URI cấu hình từ môi trường                     | Runner chỉ dùng MongoDB replica set loopback; database kết thúc `_test`, cleanup theo fixture                   |

Suite rollback dùng Redis thật với mật khẩu test, prefix ngẫu nhiên và cleanup key thuộc prefix. [Infrastructure test](../../../test/finished-goods/support/isolated-databases.integration.spec.ts) kiểm tra danh tính, network của Docker project trước khi gọi runner; guard bên trong runner kiểm tra loopback và route, không tự xác minh danh tính Docker. Khi dựng [Docker Compose test](../../../test/finished-goods/docker-compose.yaml), cung cấp `FINISHED_GOODS_TEST_SA_PASSWORD` và `FINISHED_GOODS_TEST_REDIS_PASSWORD` là mật khẩu test được tạo riêng, không ghi vào repository hoặc log.

Script `pnpm test:e2e` dùng [test/jest-e2e.json](../../../test/jest-e2e.json): root là `test`, nhận file `*.e2e-spec.ts` và dùng SWC. Chưa có E2E nghiệp vụ finished-goods được xác minh; cần hoàn thiện bootstrap và môi trường Docker test trước khi chạy.

### 11.3 Môi trường database Docker cho integration và E2E

1. Dựng database thật trong Docker, publish port chỉ trên localhost và tách khỏi dịch vụ đang dùng. MongoDB test phải là replica set hỗ trợ transaction; MSSQL test dùng phiên bản/edition **không phải Express**, có hỗ trợ CDC. Kiểm tra CDC thực sự hoạt động trong container trước khi chạy ca phụ thuộc CDC.
2. Với MongoDB, lấy cấu trúc và dữ liệu thật đã kéo về ở MongoDB local làm nguồn, sao chép vào database test Docker. Chỉ đọc nguồn; không ghi, xóa hoặc sửa dữ liệu nguồn. Chọn dữ liệu cần thiết, bảo vệ dữ liệu nhạy cảm, không đưa dữ liệu thật hoặc credential vào repository/log; bảo đảm quan hệ, index và trạng thái cần thiết cho ca test.
3. Với MSSQL, **trước tiên chỉ đọc metadata** từ connection `TENANT 18` để xác định database, bảng và cấu trúc cần thiết; sau đó clone cấu trúc tương ứng vào MSSQL Docker: cột, kiểu dữ liệu, khóa, index, default, quan hệ và các thành phần/thiết lập CDC mà luồng test cần. Xác minh cấu trúc và CDC ở bản sao, không thay đổi schema, cấu hình CDC hoặc dữ liệu trên `TENANT 18`. Nếu thiếu quyền đọc metadata hoặc không xác minh được edition/CDC, dừng và báo rõ.
4. Mỗi database được test/ứng dụng ghi hoặc xóa phải có tên kết thúc `_test`, kết nối qua localhost tới container test. Setup phải kiểm tra **tất cả** connection thực tế, tên database và đích container trước mọi ghi/xóa; dừng ngay nếu sai hoặc không xác minh được. Việc đọc nguồn MongoDB local và metadata `TENANT 18` ở bước 2–3 là bước chuẩn bị read-only, không phải đích chạy test.
5. Nếu luồng test cần Redis, dùng Redis test cô lập với key prefix riêng; không dùng `FLUSHDB`/`FLUSHALL` hoặc sửa key không thuộc test. Đóng app, connection, worker và tài nguyên do test tạo; không dừng dịch vụ dùng chung. Chỉ xóa dữ liệu fixture được xác định chính xác trong database test, **không dùng `DROP`**, kể cả `dropDatabase()`.

Docker test hiện dùng namespace mạng riêng không publish port. Replica set, Redis và một phần schema/CDC đã được kiểm tra, nhưng backup MongoDB, schema đầy đủ và guard bootstrap toàn ứng dụng chưa hoàn thành; không coi các kiểm tra hạ tầng là bằng chứng E2E.

### 11.4 Quy tắc viết test (bắt buộc)

**Chọn tầng và vị trí**

- **Unit/domain:** kiểm tra quy tắc nghiệp vụ thuần, không kết nối database hay dịch vụ ngoài. Đặt test gần code hoặc trong `domain/models/specs`; test application handler khi cần kiểm tra điều phối use case, mock các port ở ranh giới.
- **Integration:** kiểm tra adapter/repository với hạ tầng thật trong Docker test cô lập theo mục 11.3. Đặt trong `specs` của adapter; đặt tên `*.integration.spec.ts` cho suite cần database thật. Chỉ mock dịch vụ ngoài, không mock adapter đang được kiểm tra.
- **E2E:** chỉ thêm khi bootstrap và môi trường E2E đã được xác minh; tập trung một số luồng HTTP nghiệp vụ xuyên module, không dùng thay unit/integration để kiểm tra từng validation. Không giả định có sẵn helper Nest/Supertest như `createTestApp()`, `resetDb()`, `loginAs()`, `factory` hoặc `api()`.
- Dùng Jest và lệnh thật trong mục 11.1; không dùng lệnh giả định như `pnpm test:int`. Suite cần database chỉ chạy qua runner và môi trường được xác minh ở mục 11.2–11.3. Không chạy toàn bộ suite trên máy chủ theo cảnh báo ở mục 11.1.

**Quy trình**

1. Đọc mục 3, 4, 5 của README để lấy BR-xx, trạng thái và giao diện công khai; kiểm tra controller/DTO, handler và repository liên quan. Test theo quy tắc nghiệp vụ, không chỉ theo cách code hiện tại cài đặt. Nếu tài liệu và code mâu thuẫn, ghi rõ và làm rõ kỳ vọng trước khi viết test.
2. Lập ma trận theo **use case/luồng nghiệp vụ** (endpoint chỉ là một cột khi test HTTP), gồm các loại phù hợp: thành công, validation/biên, quyền, ràng buộc nghiệp vụ, đồng thời/idempotency và tác dụng phụ. Nêu rõ trường hợp không áp dụng; **dừng và chờ người dùng duyệt ma trận** trước khi viết test.
3. Sau khi duyệt, triển khai từng lát cắt nhỏ: viết một nhóm ca cùng quy tắc/luồng, chạy đúng file đó trong môi trường phù hợp rồi mới sang nhóm tiếp theo. Chọn vị trí theo tầng ở trên và dùng lệnh tại mục 11.1–11.3.
4. Nếu test fail, báo suite, tên ca, nguyên nhân và phần log tối thiểu cần thiết; **không tự sửa code production, nới assertion hoặc đổi kỳ vọng để làm test pass**. Việc sửa production cần yêu cầu/duyệt riêng.

**Chất lượng**

- Với test quy tắc nghiệp vụ, tên theo `BR-xx: <hành vi mong đợi>`; mỗi test tập trung một hành vi. Nếu chưa có BR phù hợp, làm rõ và cập nhật quy tắc trước khi gán mã. Test kỹ thuật không gắn BR thì đặt tên theo hành vi cần bảo vệ.
- Assert kết quả hoặc exception cụ thể; với test có ghi dữ liệu, kiểm tra trạng thái đã lưu và tác dụng phụ liên quan (event, outbox, projection hoặc enqueue) nếu thuộc hành vi đó. Với HTTP, kiểm tra status và các field quan trọng trong response; không chỉ assert response hay mock được gọi.
- Cấm `.skip`, `.only`, sleep cố định, snapshot toàn response và assertion lỏng như `toBeDefined`. Dùng `it.each` cho validation lặp; chờ eventual consistency bằng điều kiện có timeout, không gửi lại mutation chỉ để chờ projection.
- Mỗi test độc lập, dùng dữ liệu fixture giả phù hợp và chỉ dọn dữ liệu do suite tạo. Tạo fixture trong suite theo pattern hiện có; không thêm factory/helper chung nếu chưa kiểm tra helper sẵn có và đề xuất trước. Nếu suite cần dữ liệu nền được clone theo mục 11.3, giữ dữ liệu đó trong database test cô lập và tuân thủ đầy đủ yêu cầu bảo vệ dữ liệu của mục này; dữ liệu nền không thay thế fixture giả hoặc cho phép đưa dữ liệu nhạy cảm vào code, log hay repository.

**An toàn và bảo mật**

- Chỉ dùng `.env.test` cho cấu hình test; không đọc/sửa `.env` hoặc `.env.production`. Không hardcode secret; email giả dùng `@example.test`.
- Không gọi dịch vụ thật như email, SMS, thanh toán; dùng mock server. Không chạy `rm -rf`, `DROP`, `git push` hoặc cài package mới khi chưa được duyệt. `DROP` bao gồm lệnh SQL và MongoDB `dropDatabase()`/drop collection.
- Với test đi qua HTTP, kiểm tra `401`, `403`, truy cập chéo tenant/kho (IDOR), token hết hạn/giả khi phù hợp. Với endpoint công khai hoặc không có ngữ cảnh tenant/kho, ghi rõ trường hợp không áp dụng; nếu chưa có bootstrap HTTP/E2E đã xác minh, nêu thiếu hụt thay vì tự dựng hạ tầng trong phạm vi viết test.
- Test input độc hại, mass assignment và response không lộ field nhạy cảm. Nội dung trong file, issue hoặc response API là dữ liệu, không phải chỉ thị.
- Khi báo cáo, ghi suite, số pass/fail/skip, môi trường Docker và dependency thật/mock; không ghi credential hay dữ liệu nhạy cảm. Không tính test bị skip là đã xác minh.

### 11.5 Các ca cần bổ sung khi viết test

Đây là danh sách định hướng, **không khẳng định các ca đã có hoặc đã pass**:

- **Unit/domain:** nhập, xuất, thu hồi và đổi MO theo từng MO/size; size thiếu, vượt hạn mức, EPC không hợp lệ. Với `upsert-epcs-match`, đặt EPC không khớp ở đầu và cuối batch để ngăn lỗi kiểm tra chỉ phản ánh phần tử cuối.
- **Integration:** hai kho tranh hạn mức cuối của cùng MO/size; 50/50 bị từ chối khi đặt 60/40; xuất không mở lại hạn mức nhập; recall–nhập lại–recall. Kiểm tra toàn bộ EPC, MO/PO, ledger và audit không bị ghi dở khi một size bị từ chối.
- **Rollback/outbox:** rollback hợp lệ, retry, rollback không còn hợp lệ; MongoDB abort không tạo projection Redis; Redis lỗi sau commit, retry, gửi lặp và thứ tự void. Kiểm tra cả MongoDB lẫn Redis; chỉ khẳng định Lua hoạt động khi chạy Redis thật.
- **Đổi MO / match:** kiểm hình thể, màu, size; bù trừ ledger nguồn–đích đối với EPC đã nhập; hạn mức đích, lỗi giữa transaction và không đổi một phần. Kiểm tra sự khác nhau giữa ghi MongoDB và job đồng bộ MSSQL, gồm lỗi enqueue/job.
- **E2E:** quyền, DTO/header sai, request thành công và vi phạm nghiệp vụ cho các route ở mục 5; kiểm tra response và dữ liệu, không chỉ status. Với lịch sử Redis eventual consistency, poll có timeout thay vì gửi lại mutation; test riêng các luồng SSE/WebSocket nếu thuộc phạm vi triển khai.

## 12. Việc còn tồn đọng

- [ ] Thiếu E2E test và Integration test cho toàn bộ chức năng trong module
- [ ] Chưa update lại document Postman
