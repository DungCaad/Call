# Gọi nhắc nhở sinh viên

Frontend HTML/CSS/JavaScript tĩnh được host trên GitHub Pages. Cloudflare Worker xác minh CAPTCHA, tài khoản và mật khẩu; đọc Google Sheet; rồi lọc số điện thoại theo quyền của từng `user_id`. Không dùng Google Sign-In để đăng nhập.

## Cấu trúc Google Sheet

Tạo hai tab trong cùng một spreadsheet.

### Tab sinh viên

Worker đọc tab có `gid` đặt trong `STUDENTS_GID` (mặc định `0`). Hàng đầu tiên dùng các cột trong danh sách sinh viên:

`Đã gọi`, `link gọi`, `Mã SV`, `Họ và tên lót`, `Tên`, `Điện thoại di động`, `Cơ sở`, `CCAV`, `CCTH`, `NCKH`, `Số nội dung phải đạt`, `Số nội dung còn thiếu`, `Nội dung cần nhắc nhở`, `Kiểm tra dữ liệu`, `Ghi chú`.

Để giữ nguyên thứ tự CSV, thêm cột `Quyền truy cập` sau `Ghi chú`, sau đó thêm `Ghi chú cuộc gọi`. Cột `Quyền truy cập` chứa mảng JSON các mã user, ví dụ `["user_001","user_002"]`. Chỉ user có mã nằm trong mảng mới thấy dòng đó; admin thấy mọi dòng. Nếu ô quyền để trống, user vẫn đăng nhập được nhưng không thấy hồ sơ nào. Ghi chú cuộc gọi được đồng bộ vào cột `Ghi chú cuộc gọi` sau khi ngừng gõ khoảng một giây. Ứng dụng tìm dữ liệu theo tên cột nên vị trí cột quyền có thể thay đổi.

### Tab tài khoản `TaiKhoan`

Tab mặc định tên `TaiKhoan`, với hàng tiêu đề đúng như sau:

`username`, `password`, `user_id`, `role`, `active`

Ví dụ:

| username | password | user_id | role | active |
|---|---|---|---|---|
| admin | mật khẩu đăng nhập | admin_001 | admin | TRUE |
| user01 | mật khẩu đăng nhập | user_001 | user | TRUE |

Người dùng đăng nhập bằng `username` và mật khẩu. Tab `TaiKhoan` hiện lưu mật khẩu dạng văn bản theo yêu cầu. Hãy giới hạn quyền xem tab này vì người có quyền xem Sheet sẽ đọc được các mật khẩu. Worker vẫn chấp nhận các mã PBKDF2 cũ trong cột `password` hoặc `password_hash`. Admin thêm, sửa hoặc khóa tài khoản trực tiếp trong tab `TaiKhoan`. Khi đổi `user_id`, cập nhật mảng `Quyền truy cập` tương ứng.

`role` chỉ nhận `admin` hoặc `user`; `active` phải là `TRUE` để cho phép đăng nhập. Tài khoản nên có mật khẩu ít nhất 10 ký tự.

## Cấu hình Google, CAPTCHA và Cloudflare Worker

1. Bật Google Sheets API, tạo service account và chia sẻ spreadsheet cho email service account với quyền Editor để ghi chú cuộc gọi được đồng bộ.
2. Tạo reCAPTCHA v2 Checkbox cho hostname GitHub Pages, ví dụ `dungcaad.github.io`. Site key công khai được đặt trong `app.js`; secret key chỉ đặt trong Worker.
3. Đưa nội dung `captcha-worker.js` lên Cloudflare Worker.
4. Đặt các Worker Variables:
   - `ALLOWED_ORIGIN`: `https://dungcaad.github.io`
   - `ALLOWED_HOSTNAME`: `dungcaad.github.io`
   - `GOOGLE_SHEET_ID`: ID trong link spreadsheet
   - `STUDENTS_GID`: `0` hoặc gid của tab sinh viên
   - `USERS_TAB_NAME`: `TaiKhoan` (có thể bỏ qua nếu dùng tên mặc định)
5. Đặt các Worker Secrets:
   - `RECAPTCHA_SECRET`: secret key của CAPTCHA
   - `CAPTCHA_TICKET_SECRET`: chuỗi ngẫu nhiên dài dùng để ký vé CAPTCHA và phiên đăng nhập
   - `GOOGLE_SERVICE_ACCOUNT_JSON`: toàn bộ nội dung JSON key service account

Không cần OAuth Client ID hay Workers KV cho luồng đăng nhập hiện tại. Không commit service account JSON hoặc bất kỳ secret nào lên GitHub.

## GitHub Pages

Trong repository, mở **Settings → Pages**, chọn **Deploy from a branch**, nhánh `main`, thư mục `/ (root)`. Trang sẽ có tại `https://dungcaad.github.io/Call/` sau khi GitHub hoàn tất build.

## Dữ liệu cuộc gọi

Trạng thái gọi được lưu trong `localStorage` riêng theo `user_id` trên trình duyệt hiện tại. Ghi chú cuộc gọi được Worker đồng bộ lên cột `Ghi chú cuộc gọi` của Google Sheet.

Trên thiết bị cá nhân, có thể bật `Ghi nhớ đăng nhập trên thiết bị này` để lưu mã phiên ký trong trình duyệt; phiên không tự hết hạn nhưng bị vô hiệu khi mật khẩu đổi, tài khoản bị khóa, hoặc vai trò/mã user đổi. Mật khẩu không được lưu. Bấm `Đăng xuất` để xóa mã phiên khỏi thiết bị. Không bật tùy chọn này trên thiết bị dùng chung.
