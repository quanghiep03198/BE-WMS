---
module: defective-goods
status: draft
bounded_context: defective-goods
entrypoints:
   - src/modules/defective-goods/defective-goods.module.ts
   - src/modules/defective-goods/presentation/controllers/defective-goods.controller.ts
last_reviewed: 2026-12-28
---

# Defective Goods - Quản lý giày lỗi và giày mẫu

## 1. Phạm vi

**Chịu trách nhiệm**

- Ghi nhận thông tin giày lỗi, giày mẫu và liên kết với tem EPC theo từng vòng đời sử dụng.
- Quản lý việc nhập kho, vị trí lưu trữ, xuất kho và hạ hạng từ B xuống C.
- Theo dõi tồn kho, báo cáo nhập/xuất theo ngày và hỗ trợ tra cứu, xuất báo cáo.

**Không chịu trách nhiệm**

- Quản lý dữ liệu gốc của PO, MO và danh mục mẫu giày từ các hệ thống nguồn.
- Xác định lỗi thực tế của giày hoặc quyết định chất lượng thay cho người phụ trách.

## 2. Thuật ngữ nghiệp vụ

| Thuật ngữ       | Định nghĩa                                                                                                                                                  | Tên trong code                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| EPC             | Mã nhận diện tem có thể được tái sử dụng cho các thông tin giày khác nhau qua nhiều vòng đời.                                                               | `epc`                                           |
| Vòng đời        | Một lần gắn EPC với một bộ thông tin giày. Khi vòng đời kết thúc, EPC có thể được dùng cho vòng đời mới; thông tin cũ cần được phân biệt với thông tin mới. | Bản ghi `DefectiveGoods`                        |
| Đang hoạt động  | Vòng đời còn hiệu lực, có thể đang chờ nhập hoặc đang tồn kho. Một EPC có tối đa một vòng đời đang hoạt động.                                               | `deleted: false` trong ràng buộc index hiện tại |
| Loại B          | Giày lỗi loại B, quản lý theo đôi.                                                                                                                          | `B_GRADE` / `B`                                 |
| Loại C          | Giày lỗi loại C, quản lý theo từng chân.                                                                                                                    | `C_GRADE` / `C`                                 |
| Giày mẫu        | Giày dùng cho nghiên cứu, phát triển; tính theo đôi.                                                                                                        | `RESEARCH_DEVELOPMENT` / `RD`                   |
| Phối tem        | Gắn EPC với thông tin giày và lỗi cần thiết để nhận diện vòng đời.                                                                                          | `combination_strategy`                          |
| Nhập kho        | Ghi nhận hàng vào vị trí kho sau khi phối tem đầy đủ.                                                                                                       | `inbound_at`, `storage_location`                |
| Xuất kho        | Kết thúc việc lưu kho của vòng đời theo mục đích xuất.                                                                                                      | `outbound_at`, `outbound_purpose`               |
| Hạ hạng         | Chuyển hàng B đang tồn thành C và tiếp tục theo dõi trong kho.                                                                                              | `B_TO_C`                                        |
| Đôi / từng chân | B và giày mẫu dùng `prs`; C dùng `pcs`.                                                                                                                     | `DefectiveGoodsUnit`                            |

## 3. Quy tắc nghiệp vụ

### BR-01 Một EPC có nhiều vòng đời, tối đa một vòng đời hoạt động

- Có thể dùng lại cùng EPC cho một bộ thông tin giày lỗi khác sau khi vòng đời trước kết thúc.
- Tại mọi thời điểm, một EPC có tối đa một vòng đời hoạt động. Vòng đời chờ nhập cũng chiếm EPC đó.
- Khi phối tem, nếu EPC đã có vòng đời hoạt động thì từ chối tạo vòng đời mới. Khi EPC đã được giải phóng, tạo bản ghi mới để phân biệt với vòng đời trước.
- Hạ B xuống C giữ nguyên vòng đời và EPC hoạt động. Xuất kho thực sự kết thúc vòng đời, giải phóng EPC để sử dụng lại.
- Khi nhiều yêu cầu phối cùng EPC đồng thời, chỉ một yêu cầu được thành công.

### BR-02 Chỉ nhập sau khi phối tem đầy đủ

- Chỉ nhập vòng đời đã có EPC và thông tin bắt buộc hợp lệ. Thông tin gồm loại hàng, thương hiệu, mã mẫu khách hàng và nhà máy, màu, size, vị trí lỗi và mô tả lỗi. Với loại B, cần thông tin PO và MO; cần xác nhận cách xử lý giá trị PO mặc định `PRELOAD`.
- Khi nhập phải có vị trí kho. Vòng đời chưa nhập và còn hoạt động mới được nhập; nhập lặp không làm tăng tồn.
- Lưu thời điểm nhập, vị trí và người thao tác khi nhập thành công.

### BR-03 Chỉ xuất sau khi đã nhập kho

- Chỉ xử lý xuất cho vòng đời đang hoạt động, đã có thời điểm nhập và vị trí kho.
- Xuất thực sự ghi mục đích, thời điểm xuất và người thao tác, kết thúc vòng đời. Không xuất lại vòng đời đã kết thúc.
- Với mục đích giao hàng (`SHIPPING`), phải có PO. Các mục đích hiện có gồm `SHIPPING`, `LAB`, `RUIN` và `B_TO_C`; riêng `B_TO_C` áp dụng BR-04.

### BR-04 Hạ B xuống C không tính là xuất

- Chỉ hạ hạng hàng loại B đã nhập kho và còn hoạt động.
- Sau hạ hạng, loại hàng là C, đơn vị là `pcs`; giữ EPC, thông tin nhập và vị trí kho. Không ghi thời điểm xuất hoặc kết thúc vòng đời.
- Giảm tồn B và tăng tồn C theo số chân thực tế được hạ hạng. Không ghi nhận giao dịch này vào báo cáo xuất kho. Có thể lưu mục đích `B_TO_C` để truy vết thao tác.
- Cách phân bổ EPC và số lượng khi một đôi được tách thành hai chân cần được xác nhận trước khi triển khai hạ hạng; không tự suy ra một bản ghi C tương đương một đôi.

### BR-05 Đơn vị theo loại hàng

| Loại            | Đơn vị       | Ví dụ                          |
| --------------- | ------------ | ------------------------------ |
| B               | `prs` (đôi)  | 3 đôi B được ghi là 3 `prs`.   |
| Giày mẫu (`RD`) | `prs` (đôi)  | 2 đôi mẫu được ghi là 2 `prs`. |
| C               | `pcs` (chân) | 3 chân C được ghi là 3 `pcs`.  |

- Báo cáo và tồn kho phải giữ đơn vị theo loại. Không cộng trực tiếp `prs` với `pcs` thành một số lượng chung.
- Khi chuyển đủ một đôi B thành hai chân C, biến động tương ứng là giảm 1 `prs` B và tăng 2 `pcs` C. Cần xác nhận cách xử lý khi chỉ một chân của đôi được hạ hạng.

## 4. Vòng đời / máy trạng thái

```mermaid
stateDiagram-v2
  state "Đã phối, chờ nhập" as READY
  state "Tồn kho B / mẫu / C" as STOCK
  state "Kết thúc vòng đời" as CLOSED
  [*] --> READY: Phối tem đầy đủ
  READY --> STOCK: Nhập kho
  STOCK --> STOCK: Hạ B xuống C
  STOCK --> CLOSED: Xuất kho thực sự
  CLOSED --> [*]
```

| Sự kiện         | Điều kiện và tác dụng                                                            |
| --------------- | -------------------------------------------------------------------------------- |
| Phối tem        | EPC chưa có vòng đời hoạt động; tạo vòng đời với thông tin hợp lệ.               |
| Nhập kho        | Đã phối đầy đủ, chưa nhập; ghi vị trí và thời gian nhập.                         |
| Hạ hạng         | B đang tồn kho; chuyển thành C, đổi đơn vị và giữ vòng đời hoạt động theo BR-04. |
| Xuất kho        | Đang tồn kho; ghi mục đích và thời gian xuất, kết thúc vòng đời.                 |
| Tái sử dụng EPC | Vòng đời trước đã kết thúc; tạo vòng đời mới với thông tin mới.                  |

Trạng thái trên mô tả nghiệp vụ. Code hiện suy ra trạng thái chủ yếu từ `deleted`, `inbound_at`, `storage_location` và `outbound_at`.

## 5. Giao diện công khai

### 5.1 HTTP API

Các đường dẫn theo [DefectiveGoodsController](./presentation/controllers/defective-goods.controller.ts), chưa gồm prefix/version chung. `DG` là `DG_WAREHOUSE_STAFF`, `IE` là `INDUSTRIAL_ENGINEERING_STAFF`.

| Method | Đường dẫn                                     | Mục đích                                      | Vai trò         |
| ------ | --------------------------------------------- | --------------------------------------------- | --------------- |
| GET    | `/defective-goods`                            | Tra cứu thông tin giày                        | MANAGER, DG     |
| POST   | `/defective-goods/create`                     | Phối tem, tạo bản ghi                         | DG              |
| PATCH  | `/defective-goods/update/:id`                 | Cập nhật thông tin bản ghi                    | DG              |
| DELETE | `/defective-goods/delete/:id`                 | Xóa bản ghi                                   | DG              |
| POST   | `/defective-goods/delete`                     | Xóa nhiều theo ID hoặc bộ lọc                 | DG              |
| GET    | `/defective-goods/inoutbound-epcs/:stockFlow` | Tra cứu EPC phục vụ `inbound` hoặc `outbound` | MANAGER, DG     |
| POST   | `/defective-goods/retrieve-size-qty`          | Tổng hợp size và số lượng từ EPC quét         | MANAGER, DG     |
| PATCH  | `/defective-goods/inbound`                    | Nhập kho                                      | DG              |
| PATCH  | `/defective-goods/outbound`                   | Xuất kho hoặc yêu cầu hạ hạng `B_TO_C`        | DG              |
| GET    | `/defective-goods/daily-inbound`              | Báo cáo nhập theo ngày                        | MANAGER, DG, IE |
| GET    | `/defective-goods/daily-outbound`             | Báo cáo xuất theo ngày                        | MANAGER, DG, IE |
| GET    | `/defective-goods/export-daily-inbound`       | Xuất báo cáo nhập                             | MANAGER, DG, IE |
| GET    | `/defective-goods/export-daily-outbound`      | Xuất báo cáo xuất                             | MANAGER, DG, IE |
| GET    | `/defective-goods/inventory`                  | Tra cứu tồn kho                               | MANAGER, DG, IE |
| GET    | `/defective-goods/export-inventory-report`    | Xuất báo cáo tồn                              | MANAGER, DG, IE |

### 5.2 Dữ liệu đầu vào

- `combination_strategy` hỗ trợ `uhf` (danh sách EPC), `usb` (một EPC) và `manually` (size và số lượng, hệ thống sinh EPC).
- Khi nhập, gửi `combination_strategy`, `epcs` nếu không dùng `manually`, và `storage_location`.
- Khi xuất hoặc hạ hạng, gửi `combination_strategy`, `epcs` nếu không dùng `manually`, `outbound_purpose` và `po` khi giao hàng. Luồng `manually` chọn theo bộ lọc và có thể giới hạn bằng `take`.
- Dùng [DTO tạo](./application/dto/defective-goods.dto.ts) và [DTO nhập/xuất](./application/dto/inoutbound.dto.ts) để đối chiếu định dạng hiện tại.

### 5.3 Domain event và tích hợp

- [Domain events](./domain/events/defective-goods.events.ts) gồm sự kiện thay đổi, nhập và xuất. Hạ hạng chỉ phát sự kiện thay đổi theo model hiện tại.
- [Stock report handler](./application/events/defective-goods-stock-report.handler.ts) tổng hợp sự kiện nhập/xuất vào báo cáo qua unit of work.
- [Saga](./application/sagas/defective-goods.saga.ts), [consumer](./infrastructure/queues/consumers/sync-defective-goods.consumer.ts) và [CDC](./infrastructure/cdc/defective-goods.cdc.ts) phục vụ đồng bộ dữ liệu với MSSQL.

## 6. Mô hình dữ liệu

### 6.1 Nơi lưu

| Nơi lưu                    | Vai trò                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| MongoDB `defective_goods`  | Bản ghi giày theo EPC và vòng đời, thông tin lỗi, trạng thái nhập/xuất.                                                   |
| MongoDB báo cáo hàng lỗi   | Tổng hợp sự kiện nhập và xuất phục vụ báo cáo ngày.                                                                       |
| MSSQL `dv_defective_goods` | Dữ liệu hàng lỗi phục vụ tích hợp; xem [đặc tả bảng](./infrastructure/persistence/mssql/entities/defective-goods.std.md). |

### 6.2 Trường và ràng buộc

| Trường                                                                                             | Ý nghĩa                                                                                      |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `_id`, `epc`                                                                                       | ID bản ghi vòng đời và mã tem; nhiều bản ghi có thể dùng cùng EPC ở các thời điểm khác nhau. |
| `defective_category`, `unit`                                                                       | Loại B/C/RD và đơn vị tương ứng theo BR-05.                                                  |
| `po`, `mo_no`, `brand_name`, `cust_shoes_style`, `factory_shoes_style`, `color_sn`, `size_numcode` | Thông tin nhận diện hàng trong vòng đời.                                                     |
| `defective_location`, `defective_description`, `shoe_source`                                       | Vị trí, mô tả lỗi và nguồn phát sinh.                                                        |
| `inbound_at`, `storage_location`                                                                   | Thời điểm và vị trí nhập kho.                                                                |
| `outbound_at`, `outbound_purpose`                                                                  | Thời điểm và mục đích xuất hoặc hạ hạng.                                                     |
| `deleted`, `created_by`, `updated_by`, các timestamp                                               | Trạng thái hiệu lực và thông tin truy vết.                                                   |

- Schema hiện có unique partial index trên `epc` với `deleted: false`, hỗ trợ BR-01 khi trường `deleted` được ghi nhất quán.
- Schema hiện có TTL 7 ngày trên `outbound_at`. Nếu cần lưu đầy đủ lịch sử nhiều vòng đời lâu dài, phải xác định nơi lưu lịch sử bền vững trước khi áp dụng TTL.

## 7. Luồng xử lý chính

### 7.1 Phối tem

1. Kiểm tra thông tin bắt buộc theo loại hàng và cách phối tem.
2. Nhận EPC từ thiết bị hoặc sinh EPC khi phối thủ công. Kiểm tra EPC chưa có vòng đời hoạt động.
3. Tạo bản ghi mới, xác định đơn vị theo loại và ghi người tạo. Xử lý xung đột EPC khi ghi đồng thời.

### 7.2 Nhập kho

1. Chọn EPC hoặc bản ghi chờ nhập theo bộ lọc thủ công.
2. Kiểm tra BR-02 và vị trí kho. Ghi thời điểm nhập, vị trí và người cập nhật.
3. Ghi sự kiện nhập vào báo cáo cùng thay đổi tồn kho. Code hiện xử lý theo lô trong transaction cho từng lô.

### 7.3 Xuất kho

1. Chọn hàng đang tồn và mục đích xuất; kiểm tra BR-03 và PO nếu giao hàng.
2. Với xuất thực sự, ghi thời điểm xuất, kết thúc vòng đời và ghi báo cáo xuất.
3. Cho phép dùng lại EPC cho một vòng đời mới sau khi vòng đời cũ kết thúc.

### 7.4 Hạ B xuống C

1. Kiểm tra hàng loại B đang tồn và xác định số chân chuyển hạng.
2. Cập nhật loại và đơn vị theo BR-04, BR-05; giữ vị trí và thời điểm nhập.
3. Điều chỉnh tồn theo đơn vị, không ghi báo cáo xuất. Code hiện giữ vòng đời khi `B_TO_C` nhưng cần bổ sung kiểm tra loại B và cập nhật `unit`.

### 7.5 Đồng thời và đồng bộ

- Bảo vệ tính duy nhất EPC hoạt động tại lúc ghi bằng index. Kiểm tra lại trạng thái khi cập nhật để tránh nhập hoặc xuất hai lần.
- Repository hiện dùng điều kiện `updated_at` trong bulk update và kiểm tra số bản ghi khớp. Các lô trước có thể đã thành công nếu lô sau lỗi.
- Theo dõi hàng đợi và CDC khi đối soát MongoDB với MSSQL vì việc đồng bộ diễn ra bất đồng bộ.

### 7.6 Ví dụ kiểm tra nghiệp vụ

| Tình huống                                              | Kết quả mong đợi                                                              |
| ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| EPC X đã phối cho mẫu A, chưa nhập; phối tiếp cho mẫu B | Từ chối vì vòng đời A còn hoạt động.                                          |
| EPC X đã xuất khỏi kho; phối cho mẫu B                  | Tạo vòng đời mới cho B, giữ thông tin vòng đời A theo chính sách lưu lịch sử. |
| Tem chưa đủ thông tin hoặc chưa nhập kho                | Từ chối nhập nếu thiếu thông tin; từ chối xuất nếu chưa nhập.                 |
| Hạ 1 đôi B thành đủ 2 chân C                            | Giảm 1 `prs` B, tăng 2 `pcs` C, không tăng số lượng xuất.                     |
| Nhập 2 đôi mẫu và 3 chân C                              | Báo cáo riêng 2 `prs` mẫu và 3 `pcs` C.                                       |

## 8. Xử lý lỗi

| Tình huống                                    | Hành vi nghiệp vụ / code liên quan                                  |
| --------------------------------------------- | ------------------------------------------------------------------- |
| EPC đã hoạt động                              | Từ chối phối mới; `ActiveEpcsRecombinationException`.               |
| Chưa phối đủ thông tin hoặc thiếu vị trí nhập | Từ chối nhập, trả lỗi kiểm tra dữ liệu.                             |
| Không còn hàng chờ nhập                       | `NoDefectiveGoodsToStockInException`.                               |
| Nhập vòng đời đã kết thúc                     | `StockInDeactivatedException`.                                      |
| Xuất trước khi nhập                           | `NotStockedInYetException`.                                         |
| Không tìm thấy hàng phù hợp để xuất           | `DefectiveGoodsNotFound` trong handler hiện tại.                    |
| Hạ hạng sai loại hoặc sai đơn vị              | Từ chối theo BR-04 và BR-05; cần bổ sung kiểm tra trong code.       |
| Trạng thái thay đổi khi ghi                   | Không ghi đè; repository hiện báo lỗi nếu số bản ghi khớp không đủ. |

## 9. Quyết định thiết kế

- Tách ID vòng đời khỏi EPC để có thể tái sử dụng tem và tra cứu từng lần sử dụng.
- Dùng ràng buộc duy nhất ở tầng lưu trữ để bảo vệ EPC hoạt động khi có yêu cầu đồng thời.
- Phân biệt biến động hạ hạng với xuất kho để báo cáo và tồn kho phản ánh đúng hàng còn trong kho.
- Lưu đơn vị cùng loại hàng để tránh cộng lẫn đôi và từng chân. Việc quy đổi phải dựa trên số chân thực tế.
- Ghi biến động và báo cáo trong cùng transaction cho từng lô để giảm sai lệch dữ liệu.
- Model hiện cũng gán loại C khi xuất với mục đích `RUIN`. Cần xác nhận hành vi này vì `RUIN` kết thúc vòng đời, còn `B_TO_C` giữ hàng trong kho.

## 10. Việc còn tồn đọng

- [ ] Xác nhận thời hạn lưu lịch sử EPC và nơi lưu khi TTL xóa bản ghi đã xuất.
- [ ] Xác nhận cách tách EPC và ghi nhận số chân khi hạ một đôi hoặc một phần đôi B xuống C.
- [ ] Bổ sung kiểm tra hạ hạng chỉ từ B đang tồn; cập nhật `unit` thành `pcs` và kiểm tra báo cáo tồn sau chuyển hạng.
- [ ] Kiểm tra mọi đường ghi, kể cả cập nhật và CDC, để bảo đảm tính duy nhất EPC, điều kiện nhập/xuất và đơn vị theo loại.
- [ ] Đối chiếu yêu cầu PO/MO của B với DTO hiện chỉ kiểm tra `mo_no` và có PO mặc định `PRELOAD`.
- [ ] Bổ sung test cho tái sử dụng EPC, yêu cầu đồng thời, nhập/xuất lặp, hạ hạng không tạo báo cáo xuất và đơn vị B/C/RD.
