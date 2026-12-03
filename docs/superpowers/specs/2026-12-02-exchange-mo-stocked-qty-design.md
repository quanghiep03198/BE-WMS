# Thiết kế bù trừ số lượng nhập kho khi chuyển lệnh sản xuất

## Mục đích

Khi EPC thành phẩm được chuyển từ lệnh sản xuất (MO) này sang MO khác, cần giữ cho số lượng nhập kho lũy kế và số lượng trong tháng hiện tại nhất quán với việc chuyển EPC. Chỉ tính EPC được chuyển đồng thời có `status = scanning` và `previous_status = instock`, nhóm theo MO nguồn và size.

## Mục tiêu và ngoài phạm vi

- Giảm `size_ledger.<size>.stocked_in_qty` của MO nguồn và tăng trường tương ứng của MO đích theo số EPC đã nhóm.
- Áp dụng mức tăng/giảm tương ứng vào bản ghi `mo_inventory_audit` của từng MO trong tháng hiện tại (`yyyy-MM`); nếu chưa có thì tạo bản ghi ở trạng thái chờ.
- Thực hiện việc chuyển EPC và cập nhật cả hai ledger trong transaction MongoDB hiện có.
- Xác minh dữ liệu đã lưu bằng integration test trên database local `GL_data_warehouse`, sử dụng fixture có mã định danh duy nhất và chỉ dọn các fixture đó.
- Không thay đổi luồng chuyển MO MSSQL không liên quan hoặc các bản ghi audit của những tháng trước.

## Các phương án

1. **Cập nhật trong Mongo repository và cùng một transaction (đề xuất).** Đọc MO nguồn, size, `status` và `previous_status` trước khi chuyển, sau đó cập nhật EPC, ledger MO và audit tháng hiện tại trong transaction hiện có. Cách này bảo đảm tính nguyên tử và phù hợp với trách nhiệm hiện tại của method; đổi lại repository sẽ xử lý thêm hai collection ledger.
2. **Ủy quyền cập nhật ledger cho inventory service/repository.** Cách này tách trách nhiệm, nhưng cần wiring giữa các module và chia sẻ transaction cẩn thận, trong khi không tăng thêm tính nguyên tử cho thao tác này.
3. **Cập nhật ledger ngoài transaction của EPC.** Cách này đơn giản hơn tại chỗ, nhưng có thể khiến số lượng không nhất quán nếu thao tác lỗi giữa chừng nên không đáp ứng yêu cầu chính xác.

## Ràng buộc và quyết định

- Dùng MongoDB transaction/session hiện có cùng các model đã đăng ký cho `manufacturing_orders` và `mo_inventory_audit`.
- Chỉ EPC đồng thời có `status = scanning` và `previous_status = instock` mới được tính vào số lượng bù trừ; mỗi EPC tương ứng một đơn vị được trừ khỏi ledger của MO nguồn và cộng vào ledger size tương ứng của MO đích. Khi người dùng scan, `status` chuyển sang `scanning` còn `previous_status` được giữ nguyên để rollback nếu cần, do đó điều kiện này tránh tính nhầm các document khác.
- Chỉ áp dụng thay đổi audit cho tháng hiện tại. Nếu chưa có bản ghi tháng, tạo bản ghi ở trạng thái chờ và khởi tạo các trường ledger cần thiết cho size của MO trước khi cập nhật.
- Integration test phải dùng database local `GL_data_warehouse`, không được xóa database hoặc sửa dữ liệu nghiệp vụ hiện có. Dùng mã định danh fixture được tạo riêng và chỉ dọn các bản ghi EPC, MO, audit do test tạo ra.
- Không thêm dependency mới.

## Kiểm chứng

Chạy các test repository liên quan và integration test trên MongoDB local với database `GL_data_warehouse`. Integration test phải xác nhận số lượng MO nguồn giảm, MO đích tăng, audit được điều chỉnh tương ứng và bản ghi audit tháng hiện tại còn thiếu được tạo mới.

## Bổ sung: luồng cập nhật EPC match

- Áp dụng cùng quy tắc bù trừ cho cả `exchange-manufacturing-order` và `upsert-epcs-match`, dùng logic chung trong Mongo repository và transaction của từng thao tác.
- Các truy vấn đọc EPC, ledger MO và audit trong transaction phải chỉ định `primary`, không kế thừa cấu hình kết nối `secondaryPreferred`.
- Chỉ tính EPC đồng thời có `status = scanning` và `previous_status = instock`. Với upsert, trừ theo MO và size đang lưu, cộng theo MO và size đích; thay đổi size trong cùng MO cũng được bù trừ. Không bù trừ nếu cả MO và size đều không đổi.
- Kiểm tra nguyên tử số lượng nhập hiệu dụng của từng MO/size đích sau khi bù trừ không vượt `order_qty`; nếu vượt, ném `ExcessInboundOrderException` và rollback toàn bộ thay đổi. Tạo hoặc cập nhật audit tháng hiện tại tương ứng.
- Giữ nguyên xử lý các EPC không đủ điều kiện bù trừ, chế độ `insertOnly`, các sự kiện hiện có và dữ liệu audit tháng trước. Không tự sửa dữ liệu nghiệp vụ đã lệch trước đây.
- Xác minh các luồng bằng fixture có định danh riêng trong MongoDB local `GL4_data_warehouse`; chỉ xóa fixture do test tạo ra, không xóa database.
