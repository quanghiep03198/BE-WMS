# Hướng dẫn sửa đổi và kiểm thử Inventory

Quy tắc nghiệp vụ, trạng thái và API nằm trong [README.md](./README.md).

## 1. Kiểm thử domain

Chạy từ thư mục gốc repository. Ví dụ hai suite domain không cần database:

```powershell
pnpm test --runTestsByPath src\modules\inventory\domain\models\specs\inventory-closure-schedule.spec.ts src\modules\inventory\domain\models\specs\checkout-inventory-audit.model.spec.ts
```

Test Inventory còn nằm gần handler, service, controller và repository tương ứng. Không coi test mock là bằng chứng transaction trên MongoDB thật.

## 2. Kiểm thử repository

Hai suite repository kết nối MongoDB khi biến môi trường tương ứng được đặt; nếu không, suite bị skip:

| Suite | Biến môi trường | Lưu ý |
| ----- | --------------- | ----- |
| [inventory-audit-rollback.integration.spec.ts](./infrastructure/persistence/mongodb/repositories/specs/inventory-audit-rollback.integration.spec.ts) | `INVENTORY_ROLLBACK_TEST_MONGO_URI` | Cần MongoDB hỗ trợ transaction; suite tạo database ngẫu nhiên kết thúc `_test` và xóa dữ liệu các collection trong database đó giữa các test |
| [product-inventory.repository.spec.ts](./infrastructure/persistence/mongodb/repositories/specs/product-inventory.repository.spec.ts) | `PRODUCT_INVENTORY_TEST_MONGO_URI` | Suite tạo database ngẫu nhiên với tiền tố `product_inventory_test_` và ghi fixture |

Các suite trên không tự chứng minh URI trỏ tới Docker test cô lập. **Không đặt URI tới database dùng chung hoặc production**; chỉ chạy khi đã xác minh đích và môi trường cô lập theo mục 3. Database do suite tạo có thể còn lại sau khi test đóng kết nối; không tự ý dọn ngoài phạm vi đã được xác định và cho phép.

Tên database của suite `product-inventory.repository.spec.ts` không kết thúc `_test`, nên chưa đáp ứng quy tắc đặt tên ở mục 3. Không chạy suite này theo quy tắc đó cho tới khi điều kiện được đáp ứng; chưa xác nhận có runner Inventory cô lập tương ứng.

## 3. An toàn dữ liệu test

- Chỉ ghi hoặc xóa dữ liệu trên database test Docker cô lập, có tên kết thúc `_test`; xác minh đích kết nối trước khi chạy.
- Không sử dụng database dùng chung hoặc production làm đích test; không ghi dữ liệu nhạy cảm hay thông tin xác thực vào repository hoặc log.
- Chỉ dọn dữ liệu test đã xác định; không dùng `DROP`, `dropDatabase()`, `FLUSHDB` hoặc `FLUSHALL`.

