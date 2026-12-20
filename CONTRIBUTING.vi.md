# Đóng góp cho OpenMotion

[English](CONTRIBUTING.md)

## Bắt đầu với một đóng góp hữu ích

Chào đón các nhà thiết kế, nhà sáng tạo, tác giả prompt và kỹ sư. [OpenMotion Library](library/README.md) là nơi tập trung các đóng góp sáng tạo; các thay đổi ở quy trình sản xuất cốt lõi vẫn nằm trong `skills/`.

| Đóng góp | Vị trí | Cần kèm theo |
| --- | --- | --- |
| Một phương pháp tái sử dụng được | `library/skills/<name>/SKILL.md` | Frontmatter name và description, điều kiện kích hoạt rõ ràng, các bước thực hiện và một ví dụ sử dụng thực tế. |
| Một mẫu | `library/templates/<name>/` | Mã nguồn có thể chỉnh sửa hoặc liên kết nguồn được duy trì, `TEMPLATE.md`, bản xem trước và các kiểm tra khi chuyển thể. |
| Một component chuyển động | `library/components/<name>/` | Mã nguồn hoặc công thức có ghi nhãn, thời gian, đầu vào, các lựa chọn chỉnh sửa được và ghi chú đánh giá. |
| Một hệ thống thiết kế chuyển động | `library/design-systems/<name>/MOTION_DESIGN.md` | Ngôn ngữ hình ảnh, nhịp độ, chuyển động, âm thanh, tài liệu tham khảo và tiêu chí đánh giá. |
| Một Brandkit | `library/brandkits/<name>/BRANDKIT.md` | Thông tin đã xác nhận, nội dung, nhận diện, vị trí tài nguyên và ghi chú về quyền sử dụng. |
| Một component giao diện Studio | [`open-design-ui`](https://github.com/nexu-io/open-design-ui) | Viết các điều khiển dùng chung, trạng thái, token ngữ nghĩa và ví dụ tương tác ở upstream, rồi nâng phiên bản `open-design-ui` trong `package.json`. |
| Một trang hoặc route của Studio | [studio/src/router/](docs/routing.md) | Route đường dẫn ngữ nghĩa trong `shared/spa-routes.ts`, `createAppRouter.tsx` và `routeRegistry.ts`, đăng ký lazy trong `lazyPages.ts`, đường dẫn tương đối từ gốc, không dùng tiền tố backend dành riêng, và đạt `npm run check` cùng `shellBoundary.test.ts`. |
| Nội dung giao diện Studio / i18n | [studio/src/i18n/](docs/i18n.md) | JSON theo module được đăng ký trong `manifest.ts`, đầy đủ 11 ngôn ngữ ngoài tiếng Anh, giữ nguyên các placeholder `{var}`, không import tĩnh JSON ngôn ngữ, và đạt `npm run check`. |
| Hỗ trợ runtime / editor / agent | Các module hiện có được liên kết trong [kiến trúc](docs/product/architecture.md) | Một trường hợp tái hiện được, thay đổi tập trung và các kiểm tra cho ranh giới bị ảnh hưởng. |

Hãy dùng [danh sách kiểm tra đầu mục](library/ENTRY_TEMPLATE.md), liên kết đầu mục mới từ bộ sưu tập của nó, và giữ nguyên nguồn cùng giấy phép. Ghi nhãn chính xác cho tài liệu tham khảo, công thức và ví dụ có thể chỉnh sửa. Thêm một thư mục không tự động đăng ký nó vào Studio, registry quy trình MCP hay bộ cài đặt năm Skill mặc định. Việc đóng gói dùng một danh sách tệp tường minh.

## Quy trình PR

Theo dõi review: [danh sách kiểm tra cho tác giả](CONTRIBUTING.md#follow-through-on-review) · [Hướng dẫn cho Agent](AGENTS.md#repository-pr-review-follow-up).

Theo dõi tự động: [hướng dẫn prompt và giám sát cho Agent](CONTRIBUTING.md#automatic-follow-up-with-an-agent).

Làm việc từ thư mục gốc của repo; đọc [AGENTS.md](AGENTS.md), [kiến trúc sản phẩm](docs/product/architecture.md) và tài liệu chuyên đề liên quan. Dùng phiên bản Node mà CI đã ghim. Giữ `package-lock.json` và `scripts/runtime-lock.json` đồng bộ với mọi thay đổi phụ thuộc có chủ đích.

Trước khi mở PR, hãy làm theo [hướng dẫn kiểm tra cục bộ](AGENTS.md#local-validation) và báo cáo những kiểm tra bạn thực sự đã chạy. Kiểm thử đơn vị của Studio dùng `npm run test:studio`. Việc tạo mô hình và nghiệm thu hình ảnh cần bằng chứng riêng. Không ghi đè dữ liệu người dùng thật hay cấu hình máy chủ để kiểm thử trình cài đặt.

Giữ PR tập trung và mô tả hành vi người dùng nhìn thấy cùng kết quả kiểm chứng thực tế. Các thay đổi lớn nên thảo luận trong một issue, yêu cầu hoặc mô tả PR hiện có; không cần mở issue riêng khi công việc đã được định rõ. Mỗi thay đổi cần xem xét toàn bộ kiến trúc sản phẩm và chỉ cập nhật khi cần, theo [hướng dẫn chung](AGENTS.md#product-architecture-review); không phải PR nào cũng cần sửa tài liệu. Giữ nguyên lịch sử Git hiện có và đẩy các commit tiếp nối trong quá trình review; không force-push một branch dùng chung.

Đóng góp bằng agent cũng đi theo cùng quy trình: đọc đầu mục và các nguồn, thực hiện thay đổi được yêu cầu, cập nhật hướng dẫn bị ảnh hưởng và [bản ghi thay đổi](docs/product/changes.md), chạy các kiểm tra áp dụng được, rồi báo cáo kết quả chính xác và những khoảng trống còn lại. Không coi cài đặt thành công, kết xuất kỹ thuật và nghiệm thu nội dung bởi con người là tương đương nhau.

Chỉ tài liệu công khai có chủ đích mới thuộc về repo này. Không commit thông tin đăng nhập, liên kết nội bộ, kế hoạch riêng tư, đường dẫn máy trạm hay dự án của người dùng. Việc phân phối dùng danh sách cho phép trong `scripts/distribution.ts`; tệp mới được phát hành cần một quyết định tường minh. Giữ nguyên mọi ghi nhận nguồn và thông báo giấy phép của upstream. Không tự ý thêm telemetry hay phát hành một gói khi chưa có quyết định riêng.

Các đóng góp tuân theo [giấy phép Apache-2.0](LICENSE) của repo; các component tích hợp giữ nguyên điều khoản riêng của chúng. Branch di trú này chỉ để review và không được tự động merge hay phát hành.
