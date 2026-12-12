# TESTING.md — Hướng dẫn agent viết test cho finished-goods

Đọc hướng dẫn này trước khi viết test. Quy tắc nghiệp vụ, trạng thái và API công khai lấy từ [README.md](./README.md), mục 3–5. Lệnh chạy, các suite đã xác minh, môi trường database và giới hạn an toàn lấy từ mục 11 của README; không tự suy diễn hoặc chép cấu hình môi trường sang file này.

## 1. Stack và lệnh chạy

- Test runner là Jest; dùng script `pnpm test` của repository.
- **Không dùng `pnpm test:int`**: script này không được khai báo trong `package.json`.
- Trước khi chạy test, chọn đúng lệnh và môi trường trong [README.md, mục 11](./README.md). Unit test không cần database; integration test cần runner Docker và database test cô lập. Không chạy toàn bộ suite trên máy chủ theo cảnh báo ở README.
- Không đọc `.env` hoặc `.env.production`, không tự dựng dịch vụ thật, và không cài dependency để làm test chạy.

## 2. Chọn tầng test và vị trí

| Tầng | Dùng để kiểm tra | Vị trí/pattern trong module |
| --- | --- | --- |
| Unit/domain | Quy tắc nghiệp vụ thuần, value object, transaction model; không kết nối database hay dịch vụ ngoài | Test gần code hoặc trong [`domain/models/specs`](./domain/models/specs/) |
| Application | Điều phối command/query handler; mock các port ở ranh giới khi cần | Test gần handler trong [`application`](./application/) |
| Adapter integration | Repository/adapter thực sự làm việc với hạ tầng, bao gồm transaction, ghi dữ liệu và tác dụng phụ liên quan | `specs` trong adapter, ví dụ [`MongoDB repository specs`](./infrastructure/persistence/mongodb/repositories/specs/); dùng `*.integration.spec.ts` cho suite cần database thật |
| E2E | Một số luồng HTTP nghiệp vụ xuyên module, không phải từng validation riêng lẻ | [`test/finished-goods`](../../../test/finished-goods/), tên `*.e2e-spec.ts`; chỉ viết/chạy khi bootstrap và môi trường E2E đã được xác minh trong README |

Một test có chữ `.spec.ts` không mặc nhiên là integration. Test dùng mock để kiểm tra logic vẫn là unit/application test; chỉ gọi là integration khi adapter cần kiểm tra được chạy với hạ tầng thật.

Không giả định dự án có helper chung như `createTestApp()`, `resetDb()`, `loginAs()`, `factory` hoặc `api()`. Kiểm tra helper hiện có trước; nếu thiếu, đề xuất trước khi tạo helper mới.

## 3. Lập ma trận ca test

1. Đọc quy tắc `BR-xx`, trạng thái và API trong README; sau đó chỉ đọc controller/DTO, handler, model hoặc repository liên quan tới yêu cầu.
2. Lập ma trận theo **use case/luồng nghiệp vụ**. Thêm endpoint khi ca đó thực sự đi qua HTTP:

   | Use case / luồng | Thành công | Validation / biên | Quyền | Ràng buộc nghiệp vụ | Đồng thời / lặp | Tác dụng phụ |
   | --- | --- | --- | --- | --- | --- | --- |
   | `luồng cần test` | `ca hoặc N/A` | `ca hoặc N/A` | `ca hoặc N/A` | `ca hoặc N/A` | `ca hoặc N/A` | `ca hoặc N/A` |

   Ghi `N/A` khi không áp dụng và nêu lý do; không tạo ca endpoint cho logic không đi qua HTTP.
3. **Dừng và chờ người dùng duyệt ma trận** trước khi viết test. Sau khi duyệt, làm từng nhóm ca nhỏ theo một quy tắc/luồng và chạy đúng file đó trước khi chuyển sang nhóm kế tiếp.
4. Nếu README và code hiện tại mâu thuẫn về nghiệp vụ, báo rõ điểm mâu thuẫn và hỏi để chốt kỳ vọng; không lấy hành vi đang cài đặt làm định nghĩa của quy tắc.

## 4. Tên test và assertion

- Test quy tắc nghiệp vụ dùng tên `BR-xx: <hành vi mong đợi>`. Nếu chưa có BR phù hợp, làm rõ và cập nhật quy tắc trước khi gán mã. Test kỹ thuật không gắn BR thì đặt tên theo hành vi cần bảo vệ.
- Mỗi test kiểm tra một hành vi, độc lập và không phụ thuộc thứ tự chạy. Dùng `it.each` cho các biến thể validation lặp lại.
- Assert kết quả hoặc exception cụ thể. Với thao tác ghi, kiểm tra trạng thái đã lưu; kiểm tra event, outbox, projection, enqueue hoặc lời gọi dịch vụ khi đó là tác dụng phụ của hành vi.
- Với HTTP, kiểm tra status và các field quan trọng; với test không qua HTTP, kiểm tra kết quả/exception phù hợp. Không chỉ kiểm tra response tồn tại, giá trị được định nghĩa, hoặc mock được gọi.
- Không dùng `.skip`, `.only`, sleep cố định hay snapshot toàn bộ response. Với eventual consistency, poll điều kiện có timeout; không gửi lại mutation chỉ để chờ dữ liệu đọc xuất hiện.

## 5. Fixture và an toàn dữ liệu

- Tạo fixture giả trong suite theo pattern hiện có; dùng giá trị duy nhất khi cần để các test độc lập. Chỉ dọn record/key do suite tạo.
- Không nhầm fixture của từng test với dữ liệu nền đã clone. Nếu suite cần dữ liệu nền, chỉ dùng database test cô lập và tuân thủ đầy đủ quy trình bảo vệ dữ liệu tại README mục 11.3.
- Không tạo factory/helper dùng chung nếu chưa kiểm tra helper hiện có và đề xuất trước.
- Database, Redis, biến môi trường, Docker, dữ liệu nguồn và các thao tác bị cấm phải tuân theo README mục 11. Không ghi/xóa vào database ngoài test; chỉ đọc dữ liệu nguồn hoặc metadata khi đúng các bước read-only được README mục 11.3 cho phép. Không gọi dịch vụ thật, không đưa secret hoặc dữ liệu nhạy cảm vào test/log.
- Không sửa code production để làm test pass. Nếu nghi ngờ bug, báo tên suite/ca, nguyên nhân và bằng chứng tối thiểu; sửa production cần yêu cầu/duyệt riêng.
