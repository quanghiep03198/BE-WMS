# Thiết kế đồng bộ EPC tăng dần

## Mục tiêu và phạm vi

- Tách đồng bộ `finished_goods_epcs_match` và `finished_goods_epcs` khỏi danh
  sách bước kho; tự chạy chúng trong một tiến trình riêng sau khi đồng bộ
  `mo_inventory_audit` thành công. Tiến trình chính tiếp tục các bước còn lại
  song song, sau đó chờ và báo kết quả của cả hai.
- Chỉ đồng bộ EPC của các `mo_no` thuộc `mo_inventory_audit.year_month` của
  tháng hiện tại theo giờ Việt Nam. MO xuất hiện mới phải được lấy cả lịch sử
  EPC liên quan, kể cả dữ liệu trước checkpoint.
- Tiếp tục sau gián đoạn và nhận biết bản ghi mới hoặc thay đổi, hạn chế bộ
  nhớ, mức song song và tải cơ sở dữ liệu. Không thêm biến môi trường; chỉ
  dùng cấu hình có trong `migrations/.env`.
- Không hứa một mức giảm thời gian hay tài nguyên khi chưa đo. Không thay đổi
  schema hoặc bật CDC/Change Tracking trên MSSQL. Không mở rộng phạm vi sang
  đồng bộ xóa dữ liệu nguồn.

## Các hướng đã cân nhắc

1. **Checkpoint theo thời gian nguồn và đối soát:** không cần thay đổi MSSQL;
   chạy tăng dần nhưng phải đọc lại phạm vi MO hiện tại khi đối soát. Đây là
   hướng được chọn; người dùng chọn đối soát đầy đủ hằng ngày.
2. **Change Tracking/CDC:** theo dõi thay đổi tốt hơn nhưng cần cấu hình và
   quyền phía MSSQL; hiện chưa bật.
3. **Chỉ checkpoint thời gian:** ít tải hơn nhưng có thể bỏ sót giao dịch
   commit muộn; không được chọn vì không biết giới hạn độ trễ.

## Điều phối

- Bỏ hai bước EPC khỏi danh sách lựa chọn bước của warehouse runner. Sau mỗi
  lần chạy thành công bước kiểm kê được chọn, khởi chạy worker EPC riêng; nếu
  kiểm kê thất bại hoặc không được chọn thì không khởi chạy worker.
- Worker chạy match trước EPC vì bước EPC cần dữ liệu match. Sau khi các bước
  chính kết thúc hoặc thất bại, tiến trình chính vẫn chờ worker đã khởi chạy,
  thu nhận kết quả và báo lỗi rõ ràng nếu một trong hai thất bại.
- Hỗ trợ cả đường chạy Bun và Node đã được bundle của migration. Worker dùng
  cấu hình từ `migrations/.env`, không nhận hoặc in thông tin đăng nhập qua
  đối số dòng lệnh. Truyền các lựa chọn đồng bộ EPC cần thiết một cách nhất
  quán với tiến trình chính.
- Ngăn hai worker EPC đồng thời ghi cùng đích; xử lý lỗi và khóa còn tồn tại
  rõ ràng, không tự xóa khóa của tiến trình khác.

## Dữ liệu và checkpoint

- Mỗi lần chạy xác định tháng Việt Nam, lấy tập MO hợp lệ, duy nhất từ kiểm kê
  của tháng đó. Nếu chưa có dữ liệu kiểm kê tháng hiện tại, dừng với thông báo
  rõ ràng thay vì đánh dấu đồng bộ thành công.
- Theo dõi riêng tiến độ match và EPC, theo tháng và MO hoặc phân vùng tương
  đương. Lưu tiến độ bền vững ở MongoDB; khởi tạo và hoàn tất phần lịch sử
  cho MO mới trước khi coi MO đó đã theo kịp. Khi sang tháng, xử lý tập MO
  mới mà không làm mất dữ liệu đích của tháng trước.
- Với match, dùng `created`, `updated` và khóa `keyid` để xác định bản ghi
  mới hoặc được sửa; người dùng xác nhận `updated` được cập nhật mỗi lần sửa.
  Với lượt quét, dùng `record_time`, `station_suffix`, `rfid_status` và khóa
  nguồn phù hợp, giữ quy tắc xác định trạng thái hiện tại của migration.
  Truy vấn phải xử lý an toàn các bản ghi cùng thời điểm và phân biệt nguồn
  chính với backup khi bật backup.
- Không dùng một checkpoint thời gian duy nhất như bằng chứng mọi giao dịch đã
  hiển thị: quét chồng lặp có giới hạn cho lần chạy tăng dần và đối soát đầy
  đủ tập MO trong tháng mỗi ngày khi worker được chạy. Đối soát có thể tiếp
  tục sau gián đoạn; lần chạy thành công trong ngày mới được đánh dấu hoàn tất.
  Nếu không chạy worker vào một ngày thì không có lịch nền tự phát sinh.
- Chỉ tiến checkpoint qua các batch đã ghi thành công và liên tục; batch hoàn
  thành không theo thứ tự không được làm mất batch trước đó. Retry phải an
  toàn, không nhân bản hoặc làm sai lịch sử. Không dùng collection
  `finished_goods_epcs_match_seen_*` tạm thời như checkpoint.
- Khi match thay đổi, dữ liệu phụ thuộc trong EPC phải được cập nhật tương
  ứng. EPC thiếu match phải được ghi nhận và thử lại, không bị checkpoint bỏ
  qua vĩnh viễn. Không đánh dấu thành công nếu ghi thất bại.

## Trạng thái trước đó

- Với EPC mới, khởi tạo `previous_status = status` và
  `previous_storage_location = storage_location` sau khi phân giải vị trí.
- Với EPC đã tồn tại, khi `status` hoặc `storage_location` thay đổi, lưu giá
  trị tương ứng trước cập nhật vào trường `previous_*`. Khi giá trị không
  đổi, giữ nguyên trường lịch sử đó để retry và đối soát không xóa lịch sử.
- Người dùng cho biết chỉ chạy sau giờ làm, khi không có người đang quét; không
  bổ sung cơ chế trì hoãn riêng cho EPC đang ở trạng thái `scanning`.

## Tài nguyên, vận hành và xác minh

- Dùng stream, batch giới hạn và backpressure; tránh tập EPC không giới hạn
  trong RAM và tránh tạo quá nhiều tác vụ hoặc kết nối đồng thời. Giữ các
  tùy chọn batch/concurrency hiện có, chọn mặc định thận trọng và giải thích
  chi phí của đối soát hằng ngày.
- Không thay đổi index MSSQL tự động. Metadata hiện có cho thấy không có
  index bắt đầu bằng `updated` ở bảng match; đo truy vấn và tài nguyên thực tế
  trước khi kết luận về hiệu năng hoặc đề xuất thay đổi index.
- Ghi log số MO, dòng đọc/ghi, tiến độ, thời gian, lỗi và đối soát; không ghi
  credentials. Cập nhật tài liệu chạy, phục hồi checkpoint và xử lý khóa.
- Kiểm thử lựa chọn MO/tháng, MO mới, dữ liệu cùng thời điểm, thay đổi match,
  thiếu match rồi được bổ sung, checkpoint khi batch lỗi và hoàn thành lệch
  thứ tự, retry, đối soát dữ liệu đến muộn, tháng mới, `previous_*`, khởi chạy
  worker và truyền lỗi. Kiểm thử tích hợp với database thử nghiệm khi có điều
  kiện; đo CPU/RAM/disk và thời gian với dữ liệu đại diện trước triển khai.
