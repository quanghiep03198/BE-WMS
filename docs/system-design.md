# System Design

Tài liệu mô tả cách các thành phần của hệ thống quản lý kho (WMS) kết nối và được triển khai. Sơ đồ hệ thống giải thích **ứng dụng hoạt động như thế nào**; sơ đồ triển khai giải thích **ứng dụng được đưa lên máy chủ như thế nào**.

## System Architecture Diagram

```mermaid
flowchart LR
   subgraph WMS["WMS System"]
      direction LR
      WEB["IIS<br/>Static Web Host"]
      UI["React PWA<br/>TanStack Query"]
      API["NestJS API<br/>Modular Monolith"]
      CACHE[("Redis Cache")]
      DB[("MongoDB<br/>WMS Data")]
      Q[("BullMQ Queue<br/>Redis-backed")]
      WORKER["Integration Worker"]
      CDC["CDC Consumer"]
      UI -->|HTTPS| WEB
      UI -->|REST API| API
      API -.->|SSE| UI
      API <--->|SocketIO| UI
      API -->|Read / Invalidate| CACHE
      API -->|Read / Write| DB
      DB -.->|Change Stream| API
      API -.->|Publish jobs| Q
      Q -.->|Consume jobs| WORKER
      CDC -->|Normalize / Upsert| DB
   end
   SQL[("Legacy ERP<br/>SQL Server")]
   WORKER -->|Replicate| SQL
   SQL -.->|CDC Changes| CDC

   class UI,WEB blue
   class API blue
   class DB green
   class CACHE,Q orange
   class WORKER,CDC purple
   class SQL gray
```

### Luồng hoạt động

1. Người dùng mở giao diện React PWA từ IIS. Giao diện gửi yêu cầu đến API NestJS và nhận kết quả.
2. API xử lý nghiệp vụ, đọc hoặc ghi MongoDB và sử dụng Redis để lưu tạm dữ liệu thường dùng. SSE và Socket.IO giúp giao diện nhận cập nhật từ máy chủ.
3. Với công việc cần xử lý nền, API đưa việc vào hàng đợi BullMQ; worker lấy việc và xử lý, bao gồm đồng bộ dữ liệu sang SQL Server khi cần.
4. Theo chiều ngược lại, CDC ghi nhận thay đổi trên SQL Server; ứng dụng đọc và xử lý các thay đổi này để cập nhật dữ liệu tương ứng trong MongoDB.

> **Phạm vi dữ liệu:** MongoDB là nguồn trạng thái có thẩm quyền cho luồng tồn kho thành phẩm, không phải cho toàn bộ dữ liệu MES/ERP. Việc đồng bộ giữa MongoDB và SQL Server có thể có độ trễ hoặc gặp lỗi độc lập.

### Vì sao tổ chức như vậy?

- **Modular Monolith:** các nghiệp vụ được chia thành module nhưng chạy trong cùng ứng dụng. Cách này giúp dễ quản lý và triển khai hơn so với vận hành nhiều dịch vụ riêng, đổi lại các module vẫn dùng chung vòng đời triển khai.
- **MongoDB và Redis:** MongoDB lưu dữ liệu nghiệp vụ phù hợp với từng luồng; Redis hỗ trợ lưu tạm và hàng đợi, giúp giảm việc xử lý trực tiếp trong lúc người dùng chờ.
- **Hàng đợi và CDC:** tách công việc đồng bộ khỏi yêu cầu của người dùng và chỉ xử lý các thay đổi từ hệ thống cũ thay vì đọc lại toàn bộ dữ liệu. Cần theo dõi lỗi và độ trễ đồng bộ.
- **SSE và Socket.IO:** giúp giao diện nhận thông tin mới mà không cần liên tục tải lại trang.

### Bảng chú thích bốn nhóm

| Nhóm                             | Thành phần                        | Vai trò dễ hiểu                                                                        |
| -------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------- |
| **Client Layer — giao diện**     | React PWA, IIS                    | React PWA là giao diện người dùng; IIS cung cấp các tệp giao diện cho trình duyệt.     |
| **Application Layer — ứng dụng** | NestJS API, các module nghiệp vụ  | Nhận yêu cầu, thực hiện quy tắc nghiệp vụ và trả kết quả cho giao diện.                |
| **Data Layer — dữ liệu**         | MongoDB, Redis Cache              | MongoDB lưu dữ liệu nghiệp vụ; Redis lưu tạm dữ liệu để hỗ trợ truy cập nhanh.         |
| **Integration Layer — tích hợp** | BullMQ và worker, CDC, SQL Server | Xử lý việc nền và trao đổi dữ liệu với hệ thống cũ; BullMQ dùng Redis để lưu hàng đợi. |

## Deployment Diagram

```mermaid
flowchart TB
    subgraph CI["CI/CD Pipeline"]
        direction LR
        DEV[Developer] --> GIT[GitHub]
        GIT --> ACTION[GitHub Actions]
        ACTION --> RUNNER[Self-hosted Runner]
    end
    subgraph DEP["Deployment Architecture"]
        direction LR
        IIS[IIS / React PWA]
        API[NestJS / Docker / PM2]
        DATA[(Data Services)]
        API --> DATA
    end
    RUNNER -->|Deploy Frontend| IIS
    RUNNER -->|Deploy Backend| API
    class DEV,GIT,ACTION,RUNNER purple
    class IIS,API blue
    class DATA green
```

### Luồng triển khai

1. Lập trình viên đưa mã nguồn lên GitHub; GitHub Actions chạy quy trình tự động.
2. Với backend, self-hosted runner là máy do nhóm quản lý: máy này lấy mã nguồn, cài thư viện, build ứng dụng và yêu cầu PM2 khởi động lại ứng dụng NestJS.
3. IIS cung cấp giao diện React PWA; backend kết nối các dịch vụ dữ liệu như MongoDB, Redis và SQL Server theo cấu hình môi trường.

Sơ đồ thể hiện frontend và backend ở mức tổng quan. Workflow trong repository này triển khai **backend bằng PM2** khi chạy trên nhánh `staging`; không mô tả bước triển khai frontend lên IIS. Docker Compose là một lựa chọn chạy ứng dụng và Redis, không phải bước được thể hiện trong workflow backend hiện tại.

### Vì sao triển khai như vậy?

- **GitHub Actions và runner riêng** tự động hóa các bước lặp lại và cho phép chạy triển khai trên máy chủ do nhóm quản lý.
- **PM2** quản lý tiến trình backend và hỗ trợ khởi động lại ứng dụng; **IIS** phục vụ giao diện web.
- **Tách ứng dụng và dịch vụ dữ liệu theo vai trò** giúp cấu hình, vận hành và xử lý sự cố rõ ràng hơn; sơ đồ không khẳng định chúng luôn nằm trên các máy chủ riêng.

### Components Diagram

Dự án sử dụng thư viện `@compodoc/compodoc` để xây dựng sơ đồ thành phần (Components Diagram) của ứng dụng NestJS, giúp trực quan hóa các module, service và mối quan hệ giữa chúng. Để mở sơ đồ này, hãy mở terminal và chạy lệnh sau:

```pwsh
pnpm compodoc
```
