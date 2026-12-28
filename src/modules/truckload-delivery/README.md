---
module: truckload-delivery
status: draft
bounded_context: truckload-delivery
entrypoints:
   - src/modules/truckload-delivery/truckload-delivery.module.ts
   - src/modules/truckload-delivery/presentation/controllers/truckload-delivery.controller.ts
depends_on: [OrderModule, UserModule]
last_reviewed: 2026-12-28
---

# Truckload Delivery - Đơn vận chuyển thành phẩm

## 1. Phạm vi

**Chịu trách nhiệm**

- Lập và quản lý dispatch order cho từng chuyến hàng của nhà máy, bao gồm danh sách PO và số lượng xuất của từng PO.
- Ghi nhận thông tin xe, container, chì, tình trạng container và các mốc thời gian tại nhà máy.
- Ghi nhận chữ ký của các bên tham gia và trạng thái phê duyệt chuyến hàng.
- Tra cứu, xuất báo cáo và đồng bộ dữ liệu đơn vận chuyển với MSSQL; đối chiếu ảnh biển số từ Camera AI khi có dữ liệu phù hợp.

**Không chịu trách nhiệm**

- Quản lý số lượng đặt hàng gốc của PO → tham chiếu dữ liệu từ OrderModule.
- Nhận diện biển số từ hình ảnh camera → sử dụng kết quả nhận diện do hệ thống camera cung cấp.

## 2. Thuật ngữ nghiệp vụ

| Thuật ngữ           | Định nghĩa                                                                                                                                  | Tên trong code                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Dispatch order      | Đơn vận chuyển đại diện cho một chuyến hàng của nhà máy, có mã duy nhất.                                                                    | `dispatch_order`                      |
| Mã nhà máy          | Mã nhà máy lập chuyến hàng.                                                                                                                 | `factory_code`                        |
| Lượt tạo trong ngày | Số thứ tự dùng để phân biệt các dispatch order của cùng nhà máy trong ngày.                                                                 | `seqNO` trong mã; `DispatchOrderCode` |
| PO                  | Đơn đặt hàng có số lượng đặt làm giới hạn xuất hàng. Một PO có tối đa một dòng trong một dispatch order.                                    | `packing[].po`                        |
| Số lượng đặt        | Số lượng của PO theo dữ liệu nguồn đơn hàng.                                                                                                | `order_qty`                           |
| Số lượng xuất       | Số lượng của PO được phân bổ cho chuyến hàng.                                                                                               | `packing[].outbound_qty`              |
| Tổng số lượng xuất  | Tổng số lượng xuất của tất cả PO trong chuyến hàng.                                                                                         | `total_outbound_qty`                  |
| Mã container        | Mã nhận diện vỏ container theo ISO 6346 và mã chủ sở hữu/đơn vị khai thác đăng ký với BIC.                                                  | `container_number`                    |
| Biển số xe          | Định danh xe dùng để đối chiếu kết quả nhận diện của Camera AI.                                                                             | `license_plate`                       |
| Số chì              | Mã chì niêm phong container.                                                                                                                | `seal_number`                         |
| Chữ ký XNK          | Xác nhận của nhân viên xuất nhập khẩu. API hiện dùng tên `ie_signature` cho vị trí chữ ký đầu tiên; cần xác nhận ánh xạ vai trò XNK với IE. | `ie_signature` ở API                  |
| Chữ ký kho          | Xác nhận của nhân viên kho thành phẩm.                                                                                                      | `warehouse_officer_signature`         |
| Chữ ký bảo vệ 1     | Xác nhận của bảo vệ giám sát đóng chì container.                                                                                            | `security_1_signature`                |
| Chữ ký bảo vệ 2     | Xác nhận của bảo vệ giám sát xe ra cổng nhà máy.                                                                                            | `security_2_signature`                |

## 3. Quy tắc nghiệp vụ & bất biến (Invariants)

Các mã BR dùng để tham chiếu trong code, test và PR. Bảng mô tả yêu cầu nghiệp vụ; mức độ thực thi hiện tại được ghi riêng ở mục 7 và 10.

| Mã      | Quy tắc                                                                                                                                                                                                                                            | Nơi liên quan trong code                                                                                                                                   |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BR-01` | Mỗi chuyến hàng có một mã dispatch order duy nhất. Thành phần mã gồm mã nhà máy, ngày tạo dạng `yyyyMMdd` và số thứ tự tạo trong ngày của nhà máy (`seqNO`).                                                                                       | [DispatchOrderCode](./domain/value-objects/dispatch-order-code.vo.ts), [schema](./infrastructure/persistence/mongodb/schemas/truckload-delivery.schema.ts) |
| `BR-02` | Số lượng xuất của mỗi PO trong dispatch order không được lớn hơn số lượng đặt của chính PO đó. Đề xuất áp dụng thêm giới hạn tổng phân bổ trên mọi chuyến của cùng PO không vượt số lượng đặt, phù hợp với cách tra cứu số lượng còn lại hiện tại. | [Tìm PO và tính số lượng còn lại](./application/queries/search-dispatch-purchase-orders/search-dispatch-purchase-orders.handler.ts)                        |
| `BR-03` | Trong một dispatch order không có hai dòng trùng PO. Mỗi PO chỉ có một số lượng xuất tương ứng; thêm/cập nhật PO đã có phải cập nhật dòng hiện hữu. Đơn phải có ít nhất một PO và số lượng xuất mỗi dòng là số nguyên dương.                       | [DispatchOrderModel](./domain/models/dispatch-order.model.ts), [DTO](./application/dto/truckload-delivery.dto.ts)                                          |
| `BR-04` | Đơn vận chuyển chỉ được coi là hoàn thành khi có đủ bốn chữ ký của nhân viên XNK, nhân viên kho thành phẩm, bảo vệ 1 và bảo vệ 2. Thiếu bất kỳ chữ ký nào thì chưa hoàn thành.                                                                     | [DTO chữ ký](./application/dto/truckload-delivery.dto.ts), [sign](./domain/models/dispatch-order.model.ts)                                                 |
| `BR-05` | Khi nhập mã container, mã phải viết liền, không có khoảng trắng, đúng cấu trúc nhận diện container ISO 6346 và có chữ số kiểm tra hợp lệ.                                                                                                          | [Chuẩn hóa trong model](./domain/models/dispatch-order.model.ts)                                                                                           |
| `BR-06` | Biển số xe được lưu ở dạng viết liền, không dấu và thống nhất chữ hoa để so khớp với Camera AI. Loại bỏ dấu phân cách và khoảng trắng khi chuẩn hóa; giữ nguyên thứ tự chữ và số.                                                                  | [Model](./domain/models/dispatch-order.model.ts), [repository tra ảnh](./infrastructure/persistence/mssql/repositories/car-license-plate.repository.ts)    |

### 3.1 Mã chuyến và số lượng PO

- Ví dụ mã theo cách định dạng hiện tại là `ABC-EXP-20261228-001`. `ABC` minh họa mã nhà máy dùng trong mã chuyến. Code dùng mã agency của nhà máy, nhãn `EXP` và số thứ tự ba chữ số.
- Code chọn số dương nhỏ nhất chưa được dùng trong ngày, từ `001` đến `999`. Khi hết số, không cấp thêm mã cho tiền tố đó. Unique index bảo vệ tính duy nhất khi có yêu cầu đồng thời.
- Với PO được chia chuyến, số lượng còn có thể phân bổ bằng `order_qty - tổng outbound_qty đã phân bổ cho PO`. Khi sửa một dòng, cần tính cả giá trị thay thế để tránh cộng trùng dòng cũ.
- Nếu áp dụng giới hạn tổng phân bổ, ví dụ PO đặt 1.000 sản phẩm, đã phân bổ 600 ở chuyến khác thì chuyến mới được phân bổ tối đa 400. Cần xác nhận phạm vi giới hạn và kiểm tra tại lúc ghi, kể cả khi nhiều yêu cầu cùng đến.

### 3.2 Mã container và biển số

- Mã container hàng hóa gồm 11 ký tự viết liền. Ba chữ cái đầu là mã chủ sở hữu/đơn vị khai thác đăng ký với BIC, ký tự thứ tư là loại thiết bị (`U` cho container hàng hóa), sáu chữ số tiếp theo là số sê-ri và chữ số cuối là số kiểm tra. Mẫu cấu trúc cho container hàng hóa là `^[A-Z]{3}U[0-9]{7}$`. Mẫu chỉ kiểm tra hình thức, cần tính chữ số kiểm tra để xác nhận tính hợp lệ.
- ISO 6346 còn có định danh `J` cho thiết bị tháo rời liên quan đến container và `Z` cho rơ-moóc/chassis. Phạm vi chấp nhận các loại này cần được xác nhận nếu hệ thống quản lý cả thiết bị ngoài container hàng hóa.
- Tham khảo [BIC – cấu trúc mã container](https://www.bic-code.org/identification-number/) và [chữ số kiểm tra](https://www.bic-code.org/check-digit-calculator/). Kiểm tra cấu trúc và chữ số kiểm tra chưa chứng minh tiền tố đã đăng ký với BIC.
- Ví dụ biển số `51C-123.45` được chuẩn hóa thành `51C12345`. Quy tắc này áp dụng nhất quán cho dữ liệu nhập và dữ liệu đối chiếu camera.

## 4. Vòng đời / máy trạng thái

Trạng thái nghiệp vụ hoàn thành dựa trên đủ bốn chữ ký. Code hiện có trường `approval_status` với các giá trị `pending`, `confirmed`, `request_change`; trường này được cập nhật khi bảo vệ 2 ký nếu có giá trị phê duyệt. Chưa có kiểm tra tự động bảo đảm `confirmed` đồng nghĩa đủ bốn chữ ký.

```mermaid
stateDiagram-v2
  direction LR
  state "Chờ đủ chữ ký" as PENDING
  state "Hoàn thành về nghiệp vụ" as COMPLETED
  [*] --> PENDING: Lập dispatch order
  PENDING --> PENDING: Ghi nhận chữ ký / cập nhật thông tin
  PENDING --> COMPLETED: Có đủ 4 chữ ký
```

| Sự kiện           | Điều kiện / tác dụng                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Tạo đơn           | Có ít nhất một PO hợp lệ; khởi tạo `pending`, chưa có chữ ký.                                                                |
| Bảo vệ 1 xác nhận | Khi gửi `confirmed`, ghi `container_sealing_time`; khi gửi `request_change`, xóa mốc này.                                    |
| Bảo vệ 2 xác nhận | Cập nhật `approval_status`; khi gửi `confirmed`, ghi `factory_departure_time`, khi gửi `request_change`, xóa mốc này.        |
| Đủ bốn chữ ký     | Đủ điều kiện hoàn thành theo BR-04. Yêu cầu chưa quy định thứ tự ký, quyền mở lại đơn hoặc cách xử lý khi sửa PO sau khi ký. |

## 5. Giao diện công khai

### 5.1 HTTP API

Các đường dẫn lấy từ [TruckloadDeliveryController](./presentation/controllers/truckload-delivery.controller.ts), chưa gồm prefix/version chung của ứng dụng. Quyền trong bảng là vai trò được khai báo tại controller.

| Method | Đường dẫn                                                       | Mục đích                                                           | Quyền                                                                               | HTTP thành công |
| ------ | --------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | --------------- |
| GET    | `/truckload-delivery`                                           | Danh sách đơn, phân trang và lọc                                   | MANAGER, IE_STAFF, FG_WAREHOUSE_STAFF, SECURITY_GUARD, INDUSTRIAL_ENGINEERING_STAFF | 200             |
| POST   | `/truckload-delivery/create`                                    | Tạo chuyến và danh sách PO; nhận mã nhà máy từ header FACTORY_CODE | IE_STAFF, FG_WAREHOUSE_STAFF                                                        | 201             |
| GET    | `/truckload-delivery/search-dispatch-purchase-order`            | Tìm PO theo `search`, trả số lượng đã phân bổ và còn lại           | IE_STAFF, FG_WAREHOUSE_STAFF                                                        | 200             |
| PATCH  | `/truckload-delivery/bulk-update/:dispatchOrder`                | Cập nhật thông tin chuyến                                          | IE_STAFF, FG_WAREHOUSE_STAFF                                                        | 201             |
| PUT    | `/truckload-delivery/upsert-purchase-orders/:dispatchOrder`     | Thêm hoặc cập nhật PO                                              | IE_STAFF, FG_WAREHOUSE_STAFF                                                        | 201             |
| DELETE | `/truckload-delivery/delete/:dispatchOrder/purchase-orders/:po` | Xóa một PO; xóa đơn nếu không còn PO                               | IE_STAFF, FG_WAREHOUSE_STAFF                                                        | 204             |
| DELETE | `/truckload-delivery/bulk-delete/:dispatchOrder`                | Xóa đơn                                                            | IE_STAFF, FG_WAREHOUSE_STAFF                                                        | 204             |
| PATCH  | `/truckload-delivery/update-signature/:dispatchOrder`           | Ghi chữ ký theo vai trò                                            | IE_STAFF, FG_WAREHOUSE_STAFF, SECURITY_GUARD theo từng loại chữ ký                  | 201             |
| PATCH  | `/truckload-delivery/update-container-condition/:dispatchOrder` | Cập nhật tình trạng container                                      | FG_WAREHOUSE_STAFF                                                                  | 201             |
| GET    | `/truckload-delivery/signatures/:signatureId`                   | Đọc ảnh chữ ký, hỗ trợ ETag                                        | MANAGER, IE_STAFF, FG_WAREHOUSE_STAFF, SECURITY_GUARD, INDUSTRIAL_ENGINEERING_STAFF | 200 hoặc 304    |
| GET    | `/truckload-delivery/export`                                    | Xuất báo cáo Excel                                                 | MANAGER, FG_WAREHOUSE_STAFF, IE_STAFF, SECURITY_GUARD                               | 200             |

DTO nhận `outbound_purchase_orders: [{ po, outbound_qty }]` khi tạo hoặc upsert. Khi ký, gửi `signature_type`, `signature` và `approval_status` nếu là bảo vệ. DTO yêu cầu bảo vệ chọn `confirmed` hoặc `request_change`.

### 5.2 Provider và tích hợp

| Thành phần                                                                               | Vai trò                                                            |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [OrderModule](../order/order.module.ts)                                                  | Cung cấp dữ liệu PO qua `ORDER_REPOSITORY`.                        |
| [Repository đơn vận chuyển](./application/ports/truckload-delivery.repository.port.ts)   | Đọc/ghi đơn trong MongoDB và tổng hợp số lượng đã phân bổ theo PO. |
| [Signature storage](./application/ports/signature-storage.port.ts)                       | Lưu, đọc và xóa ảnh chữ ký trong GridFS.                           |
| [Car license plate repository](./application/ports/car-license-plate.repository.port.ts) | Tra ảnh nhận diện biển số từ MSSQL.                                |
| [Audit repository](./application/ports/truckload-delivery.rmdbs.repository.port.ts)      | Đối soát dữ liệu chuyến và các dòng PO với MSSQL.                  |

### 5.3 Domain event nội bộ

[Danh sách event](./domain/events/dispatch-order.events.ts) được [TruckloadDeliverySaga](./application/sagas/truckload-delivery.saga.ts) sử dụng trong CQRS.

| Event                                                         | Khi phát                           | Xử lý trong saga                        |
| ------------------------------------------------------------- | ---------------------------------- | --------------------------------------- |
| `DispatchOrderCreatedEvent`, `DispatchOrderDeletedEvent`      | Tạo hoặc xóa đơn                   | Xếp lệnh đồng bộ MSSQL                  |
| `DispatchOrderInfoUpdatedEvent`, `DispatchOrderSignedEvent`   | Sửa thông tin hoặc ký              | Xếp lệnh đồng bộ và tra lại ảnh biển số |
| `PurchaseOrdersUpsertedEvent`, `PurchaseOrderRemovedEvent`    | Thêm, sửa hoặc xóa PO              | Xếp lệnh đồng bộ MSSQL                  |
| `ContainerConditionUpdatedEvent`, `LicensePlateCapturedEvent` | Sửa tình trạng hoặc ghi ảnh camera | Xếp lệnh đồng bộ MSSQL                  |

## 6. Mô hình dữ liệu

### 6.1 Collection và vai trò

| Nơi lưu                            | Vai trò                                                                                                        |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| MongoDB `truckload_delivery`       | Lưu một document cho mỗi dispatch order, gồm thông tin chuyến, `packing`, trạng thái, chữ ký và mốc thời gian. |
| GridFS `dispatch_order_signatures` | Lưu nội dung ảnh chữ ký; document giữ ID tham chiếu.                                                           |
| MSSQL `dv_truckload_delivery`      | Lưu dữ liệu đồng bộ theo dòng PO của chuyến; chứa chữ ký dạng data URL khi đồng bộ.                            |

### 6.2 Liên kết và tham chiếu

- `packing[].po` tham chiếu PO của OrderModule; một PO có thể xuất hiện ở nhiều chuyến khác nhau.
- `dispatch_order` là khóa nghiệp vụ chung giữa MongoDB và MSSQL. Mỗi dòng PO được nhận diện theo cặp chuyến và PO trong luồng upsert MSSQL.
- `license_plate` kết hợp cửa sổ thời gian để tìm ảnh camera. `license_plate_capture_time` và `license_plate_image` lưu thời điểm và ảnh được chọn.

### 6.3 Index và ràng buộc đáng chú ý

- Unique index `idx_dispatch_order` trên `dispatch_order` bảo vệ mã chuyến.
- Index `packing.po` hỗ trợ tra cứu và tổng hợp theo PO. Index này không tự ngăn PO trùng trong cùng document.
- Index `license_plate, container_sealing_time` hỗ trợ tra cứu chuyến theo biển số và thời gian.
- `revision` là bộ đếm dùng cho optimistic locking khi lưu qua repository.

### 6.4 Trạng thái, số lượng và truy vết

- `total_outbound_qty = sum(packing[].outbound_qty)`; model tính lại khi thêm, sửa hoặc xóa PO.
- `created_by`, `updated_by` và các timestamp phục vụ truy vết thao tác.
- `punctured_container`, `smelling_container`, `moist_container` ghi nhận tình trạng thủng, có mùi và ẩm của container.

## 7. Luồng xử lý chính

### 7.1 Tạo chuyến

1. Nhận nhà máy, danh sách PO và thông tin xe/container/chì nếu có.
2. Tra thông tin PO từ OrderModule, xác định ngày và mã agency của nhà máy.
3. Cấp mã theo BR-01, kiểm tra danh sách PO không rỗng và không trùng, tính tổng xuất rồi lưu MongoDB.
4. Nếu trùng mã do yêu cầu đồng thời, handler thử cấp lại tối đa 5 lần. Sau khi lưu thành công, phát event tạo đơn.

### 7.2 Thêm, sửa và xóa PO

1. Đọc đơn hiện tại và thông tin PO từ OrderModule khi upsert.
2. Theo BR-02 và BR-03, kiểm tra hạn mức và tính duy nhất trước khi ghi. Model hiện kiểm tra PO trùng trong đầu vào, cập nhật dòng đã có theo `po` và tính lại tổng.
3. Lưu với `revision`; nếu xóa PO cuối cùng thì xóa đơn. Phát event tương ứng sau khi ghi thành công.

### 7.3 Ký và ghi nhận trạng thái

1. Kiểm tra vai trò theo loại chữ ký tại controller.
2. Lưu ảnh chữ ký vào GridFS, cập nhật ID chữ ký và mốc thời gian liên quan.
3. Nếu lưu đơn thất bại, handler xóa ảnh mới; nếu thành công, xóa ảnh chữ ký cũ khi thay thế và phát event.
4. Đánh giá hoàn thành theo BR-04. Việc kiểm tra đủ bốn chữ ký chưa được thực thi trong hàm `sign` hiện tại.

### 7.4 Đối chiếu ảnh Camera AI

1. Khi sửa thông tin hoặc ký, saga yêu cầu tra lại ảnh nếu có biển số và đủ hai mốc thời gian.
2. Cửa sổ tra cứu là từ `container_sealing_time + 5 phút` đến `factory_departure_time + 30 phút`, gồm cả hai đầu.
3. Chọn snapshot mới nhất trong cửa sổ có biển số khớp. Model chỉ nhận ảnh mới hơn ảnh đang lưu; đổi biển số sẽ xóa ảnh cũ.
4. Nếu sửa mốc thời gian khiến ảnh hiện tại nằm ngoài cửa sổ, model xóa thông tin ảnh đó.

### 7.5 Đồng bộ MSSQL và CDC

- Saga xếp job BullMQ sau các event thay đổi. Consumer đọc trạng thái MongoDB mới nhất và đối soát các dòng PO trong MSSQL.
- [CDC handler](./infrastructure/cdc/truckload-delivery.cdc.ts) nhận thay đổi từ MSSQL, cập nhật hoặc xóa dòng PO trong MongoDB, tính lại tổng và xóa đơn khi không còn PO.
- Hai hệ lưu trữ được đồng bộ bất đồng bộ. Kết quả ghi MongoDB chưa bảo đảm MSSQL đã cập nhật.

### 7.6 Đồng thời

Repository dùng `revision` khi cập nhật đơn để phát hiện ghi đè cùng document. Cơ chế này chưa bảo vệ hạn mức của một PO khi nhiều dispatch order khác nhau được ghi đồng thời.

## 8. Xử lý lỗi

[TruckloadDeliveryExceptionFilter](./presentation/filters/truckload-delivery-exception.filter.ts) ánh xạ các lỗi sau.

| Exception                                                                             | Tình huống                                     | HTTP |
| ------------------------------------------------------------------------------------- | ---------------------------------------------- | ---- |
| `EmptyDispatchOrderException`                                                         | Đơn không có PO                                | 400  |
| `DuplicatePurchaseOrderException`                                                     | PO trùng trong danh sách đầu vào               | 400  |
| `DispatchOrderNotFoundException`, `PurchaseOrderNotFoundException`                    | Không tìm thấy đơn hoặc dòng PO cần xóa        | 404  |
| `DispatchOrderAlreadyExistsException`, `ConcurrentDispatchOrderModificationException` | Trùng mã hoặc xung đột cập nhật                | 409  |
| `DispatchOrderSequenceExhaustedException`                                             | Hết số thứ tự trong ngày                       | 409  |
| `ForbiddenException`                                                                  | Vai trò không được phép ký loại chữ ký đã chọn | 403  |

Lỗi vượt hạn mức, sai mã container và thiếu chữ ký khi xác nhận hoàn thành cần được bổ sung vào luồng kiểm tra nghiệp vụ; hiện chưa có exception riêng cho các trường hợp này.

## 9. Quyết định thiết kế (vì sao làm vậy)

### 9.1 Tách xử lý nghiệp vụ và lưu trữ

- [DispatchOrderModel](./domain/models/dispatch-order.model.ts) quản lý dòng PO, tổng xuất, chữ ký và cửa sổ ảnh. Handler điều phối repository và phát event.
- Repository ẩn chi tiết MongoDB, MSSQL và GridFS qua các port để có thể kiểm thử từng luồng.

### 9.2 Mã chuyến và đồng thời

- Đọc tiền tố theo nhà máy/ngày giúp tìm số thứ tự còn trống. Unique index và cơ chế thử lại xử lý trường hợp hai yêu cầu chọn cùng mã.
- `revision` phát hiện xung đột khi lưu cùng đơn. Việc kiểm soát hạn mức giữa nhiều đơn cần cơ chế riêng.

### 9.3 Chữ ký và ảnh camera

- Lưu ảnh chữ ký trong GridFS giúp document chuyến chỉ giữ tham chiếu. Endpoint chữ ký dùng ID bất biến làm ETag.
- Cửa sổ thời gian giúp giới hạn ảnh camera phù hợp với chuyến khi một biển số xuất hiện nhiều lần.

### 9.4 Đồng bộ hệ thống

- MongoDB lưu tổng hợp theo chuyến; MSSQL lưu theo dòng PO. Queue và CDC phục vụ trao đổi dữ liệu giữa hai hệ.
- Đồng bộ có thể trễ hoặc lỗi độc lập với thao tác ghi đơn. Cần theo dõi job và CDC khi đối soát dữ liệu.

## 10. Việc còn tồn đọng

- [ ] Thực thi BR-02 khi tạo, upsert và nhận dữ liệu CDC; kiểm tra PO tồn tại và bảo vệ hạn mức giữa các chuyến khi ghi đồng thời. Handler hiện lấy snapshot nhưng chưa chặn vượt hạn mức.
- [ ] Bảo đảm BR-03 trên mọi đường ghi, bao gồm CDC và trường hợp xóa PO cuối cùng.
- [ ] Xác nhận ánh xạ nhân viên XNK với `IE_STAFF`. API và constants dùng `ie_signature`, trong khi model và schema khai báo `tie_signature`; cần thống nhất tên trường và kiểm tra khả năng lưu/đọc chữ ký.
- [ ] Thực thi BR-04 khi xác nhận hoàn thành và xác định cách xử lý khi thay đổi đơn hoặc chữ ký sau xác nhận.
- [ ] Bổ sung kiểm tra ISO 6346 và chữ số kiểm tra cho BR-05. Hiện code chủ yếu trim và viết hoa, chưa kiểm tra định dạng hay chữ số kiểm tra.
- [ ] Bổ sung chuẩn hóa biển số theo BR-06 ở cả dữ liệu nhập và nguồn camera. Hiện code trim và viết hoa, chưa loại bỏ dấu phân cách hoặc khoảng trắng bên trong.
- [ ] Bổ sung test cho cấp mã đồng thời, hạn mức PO, PO trùng, bốn chữ ký, mã container và đối chiếu biển số.
