# Gọi nhắc nhở sinh viên

Frontend HTML/CSS/JavaScript tĩnh được host trên GitHub Pages. Cloudflare Worker xác minh CAPTCHA, tài khoản và mật khẩu; đọc Google Sheet; rồi lọc số điện thoại theo quyền của từng `user_id`. Không dùng Google Sign-In để đăng nhập.

## Cấu trúc Google Sheet

Tạo hai tab trong cùng một spreadsheet.

### Tab sinh viên

Worker đọc tab có `gid` đặt trong `STUDENTS_GID` (mặc định `0`). Hàng đầu tiên cần có các cột:

`Đã gọi`, `Mã SV`, `Họ và tên lót`, `Tên`, `Điện thoại di động`, `Nội dung cần nhắc nhở`, `Kiểm tra dữ liệu`, `Ghi chú`, `Quyền truy cập`.

Cột `Quyền truy cập` chứa mảng JSON các mã user, ví dụ `["user_001","user_002"]`. Chỉ user có mã nằm trong mảng mới thấy dòng đó; admin thấy mọi dòng. Tab này cần có hàng tiêu đề và dữ liệu sinh viên.

### Tab tài khoản `TaiKhoan`

Tab mặc định tên `TaiKhoan`, với hàng tiêu đề đúng như sau:

`username`, `password_hash`, `user_id`, `role`, `active`

Ví dụ:

| username | password_hash | user_id | role | active |
|---|---|---|---|---|
| admin | mã băm tạo từ công cụ bên dưới | admin_001 | admin | TRUE |
| user01 | mã băm tạo từ công cụ bên dưới | user_001 | user | TRUE |

Người dùng đăng nhập bằng `username` và mật khẩu. Trong Sheet chỉ lưu mã băm PBKDF2, không ghi mật khẩu rõ. Mở [`hash-password.html`](https://dungcaad.github.io/Call/hash-password.html) qua HTTPS để tạo mã băm trong trình duyệt; trang này không gửi mật khẩu đi đâu. Admin thêm/sửa/khóa tài khoản trực tiếp trong tab `TaiKhoan`. Khi đổi `user_id`, cập nhật mảng `Quyền truy cập` tương ứng.

`role` chỉ nhận `admin` hoặc `user`; `active` phải là `TRUE` để cho phép đăng nhập. Tài khoản nên có mật khẩu ít nhất 10 ký tự.

## Cấu hình Google, CAPTCHA và Cloudflare Worker

1. Bật Google Sheets API, tạo service account và chia sẻ spreadsheet cho email service account với quyền Viewer.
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

Trạng thái gọi và ghi chú do người dùng nhập được lưu trong `localStorage` riêng theo `user_id` trên trình duyệt hiện tại; chúng không đồng bộ giữa các thiết bị.
