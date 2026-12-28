# System Design

Tài liệu mô tả cách các thành phần của hệ thống quản lý kho (WMS) kết nối và được triển khai. Sơ đồ hệ thống giải thích **ứng dụng hoạt động như thế nào**; sơ đồ triển khai giải thích **ứng dụng được đưa lên máy chủ như thế nào**.

## 1. System Architecture Diagram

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

## 2. Deployment Diagram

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

    subgraph OBS["Observability & Monitoring"]
        direction LR
        PROM[Prometheus]
        COLLECTOR[Log Collector]
        LOKI[Grafana Loki]
        GRAFANA[Grafana Dashboard]

        COLLECTOR -->|Push Logs| LOKI
        GRAFANA -->|PromQL| PROM
        GRAFANA -->|LogQL| LOKI
    end

    RUNNER -->|Deploy Frontend| IIS
    RUNNER -->|Deploy Backend| API

    PROM -->|Scrape Metrics| API
    API -.->|Application Logs| COLLECTOR

    class DEV,GIT,ACTION,RUNNER purple
    class IIS,API blue
    class DATA green
    class PROM,LOKI,GRAFANA,COLLECTOR orange
```

### Luồng triển khai và vận hành

1. Lập trình viên đưa mã nguồn lên GitHub; GitHub Actions kích hoạt quy trình CI/CD tự động theo cấu hình workflow.
2. Self-hosted Runner chạy trên máy chủ do nhóm quản lý, thực hiện lấy mã nguồn, cài đặt thư viện, build ứng dụng và yêu cầu PM2 khởi động lại backend NestJS.
3. IIS Web Server phục vụ giao diện React PWA. Client giao tiếp với backend thông qua REST API, Socket.IO và Server-Sent Events (SSE).
4. Backend kết nối với MongoDB, Redis và SQL Server để xử lý nghiệp vụ, lưu trữ, quản lý cache và đồng bộ dữ liệu.
5. Nhóm Observability & Monitoring hỗ trợ giám sát hệ thống thông qua Prometheus, Loki và Grafana.

Workflow hiện tại thực hiện triển khai backend bằng PM2 trên nhánh `staging`, chưa bao gồm quy trình tự động triển khai frontend lên IIS. Docker Compose là một phương án đóng gói và vận hành ứng dụng, không phải bước triển khai trong workflow backend hiện tại.

### Giám sát và theo dõi hệ thống

- **Prometheus:** Thu thập các chỉ số hiệu suất và trạng thái hoạt động của ứng dụng từ các metrics endpoint được cấu hình.
- **Grafana Loki:** Lưu trữ và hỗ trợ truy vấn nhật ký ứng dụng tập trung.
- **Grafana:** Trực quan hóa metrics và log thông qua dashboard, hỗ trợ theo dõi hiệu suất, phát hiện bất thường và phân tích sự cố.

Nhóm giám sát hoạt động độc lập với luồng xử lý nghiệp vụ chính, hỗ trợ quá trình vận hành và bảo trì hệ thống.

### Vì sao lựa chọn kiến trúc triển khai này?

- **Automated Deployment:** GitHub Actions và Self-hosted Runner tự động hóa quá trình build và triển khai, giảm thao tác thủ công.
- **Process Management:** PM2 quản lý vòng đời tiến trình backend, hỗ trợ Cluster Mode và tự động khởi động lại khi tiến trình gặp sự cố.
- **Separation of Concerns:** Phân tách trách nhiệm giữa Web Server, Application Runtime, Data Services và Monitoring Services.
- **Observability:** Giám sát tập trung metrics và log, giúp nâng cao khả năng phát hiện, phân tích và xử lý sự cố.
- **Maintainability & Scalability:** Tạo điều kiện thuận lợi cho việc bảo trì, nâng cấp và mở rộng từng thành phần khi cần thiết.

> Sơ đồ mô tả kiến trúc triển khai và vận hành ở mức tổng quan, không mặc định các dịch vụ phải được triển khai trên những máy chủ vật lý riêng biệt hoặc toàn bộ quy trình CI/CD và giám sát đã được tự động hóa.

## 3. Components Diagram

Dự án sử dụng thư viện `@compodoc/compodoc` để xây dựng sơ đồ thành phần (Components Diagram) của ứng dụng NestJS, giúp trực quan hóa các module, service và mối quan hệ giữa chúng. Để mở sơ đồ này, hãy mở terminal và chạy lệnh sau:

```pwsh
pnpm compodoc
```
