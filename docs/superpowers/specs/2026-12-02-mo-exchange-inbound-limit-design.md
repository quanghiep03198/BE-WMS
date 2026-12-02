# Giới hạn nhập kho khi chuyển MO

## Mục đích và phạm vi

Không cho chuyển EPC nếu số lượng nhập hiệu dụng của bất kỳ size nào ở MO đích sau chuyển vượt `order_qty` của size đó. Số lượng nhập hiệu dụng là `stocked_in_qty + total_return_tx - total_recall_tx`; cho phép trường hợp bằng `order_qty`. Không thay đổi cách hạch toán MO nguồn, audit hoặc luồng chuyển MO MSSQL.

Chỉ đếm EPC thực sự làm tăng ledger MO đích: `status = scanning`, `previous_status = instock` và MO hiện tại khác MO đích. EPC khác vẫn tuân theo hành vi chuyển MO hiện tại nhưng không làm tăng số lượng dùng để kiểm tra.

## Các phương án

1. **Kiểm tra khi cập nhật MongoDB:** điều kiện và cập nhật nguyên tử bảo vệ dữ liệu khi có giao dịch đồng thời, nhưng chỉ đặt quy tắc trong tầng persistence.
2. **Tách kiểm tra persistence dùng chung với stock-in:** giảm trùng lặp, nhưng mở rộng phạm vi thay đổi sang luồng nhập kho hiện có.
3. **Policy trong domain kết hợp chốt nguyên tử tại MongoDB:** chọn phương án này theo yêu cầu đưa nghiệp vụ vào `MoExchangeTransaction.startTransaction`; chốt tại MongoDB vẫn cần thiết vì dữ liệu domain đã đọc có thể cũ khi có giao dịch đồng thời.

## Thiết kế

- Cung cấp cho `MoExchangeTransaction` số EPC đủ điều kiện theo size và tiến độ nhập hiện tại của MO đích, sử dụng dữ liệu ledger MongoDB. Giữ nguyên việc kiểm tra EPC, thông số MO và size đang có.
- Trong `startTransaction`, cộng số EPC đủ điều kiện của từng size vào nhập hiệu dụng. Nếu vượt đơn hàng, ném `ExcessInboundOrderException` trước khi áp dụng event hoặc ghi dữ liệu.
- Khi cập nhật MO đích trong transaction MongoDB, kiểm tra lại giới hạn bằng điều kiện gắn với lệnh cập nhật nguyên tử. Nếu điều kiện không thỏa, ném cùng domain exception để rollback toàn bộ thay đổi MO, audit và EPC. Không dựa vào phép đọc rồi kiểm tra đơn thuần để bảo vệ trường hợp đồng thời.
- Cập nhật filter chuyển MO để ánh xạ exception sang HTTP 400 với thông báo nhập vượt giới hạn hiện có.

## Kiểm chứng

- Unit test domain: dưới giới hạn, bằng giới hạn, vượt giới hạn, nhiều size và chỉ đếm EPC đủ điều kiện.
- Integration test MongoDB local: vượt giới hạn không thay đổi MO, audit hoặc EPC; hai giao dịch cạnh tranh không thể cùng vượt giới hạn; kiểm tra có recall/return và giao dịch vừa chạm giới hạn.
- Chạy test liên quan và typecheck; không thêm dependency hoặc xóa dữ liệu nghiệp vụ.
