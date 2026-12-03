# Gọi nhắc nhở sinh viên

Frontend là HTML/CSS/JavaScript thuần, host trên GitHub Pages. `captcha-worker.js` là Cloudflare Worker nhỏ xử lý CAPTCHA, xác thực Gmail, đọc Google Sheet, lọc quyền truy cập ở phía máy chủ và quản lý danh sách user. Trình duyệt không nhận service account key hay toàn bộ dữ liệu Sheet.

## Phân quyền và dữ liệu

### Sheet sinh viên

Tab sinh viên (mặc định `gid=0`) cần có các cột:

`Đã gọi`, `Mã SV`, `Họ và tên lót`, `Tên`, `Điện thoại di động`, `Nội dung cần nhắc nhở`, `Kiểm tra dữ liệu`, `Ghi chú`, `Quyền truy cập`.

Cột `Quyền truy cập` chứa mảng JSON các mã user, ví dụ:

```text
["user_001","user_002"]
```

Worker chỉ trả số điện thoại của dòng nếu `user_id` đăng nhập nằm trong mảng đó. Admin xem toàn bộ dòng. Google Sheet được đọc bằng service account ở Worker; chia sẻ Sheet cho email service account với quyền Viewer.

### CSV user riêng tư

CSV không đặt trong repository vì Pages công khai file tĩnh. Tạo một Workers KV namespace, bind vào Worker với tên `USERS_KV`, rồi tạo key `users.csv` trong KV. Dùng dòng đầu làm header:

```csv
email,user_id,role,active
admin@example.com,admin_001,admin,true
user@example.com,user_001,user,true
```

Thay email/mã mẫu bằng dữ liệu thật. Khởi tạo ít nhất một admin trong KV trước lần đăng nhập đầu tiên. Admin đăng nhập Google rồi dùng nút **Quản lý user** để thêm/sửa email, mã, vai trò hoặc tắt tài khoản. Khi đổi `user_id`, cập nhật các mảng ở cột `Quyền truy cập` cho mã mới. Vai trò chỉ nhận `admin` hoặc `user`; hệ thống giữ lại ít nhất một admin đang hoạt động. Cập nhật KV có thể mất đến khoảng một phút để lan đến mọi vị trí.

Mã `user_id` là mã định danh, không phải mật khẩu. Người dùng được nhận diện bằng Gmail đã đăng nhập và được ghép với mã trong CSV riêng tư.

## Cấu hình Google, CAPTCHA và Worker

1. Trong Google Cloud Console, bật Google Sheets API, tạo service account và tạo OAuth Client ID loại Web application.
2. Chia sẻ Google Sheet cho email service account với quyền Viewer.
3. Thêm JavaScript origin của Pages vào OAuth client, ví dụ `https://dungcaad.github.io`.
4. Tạo reCAPTCHA v2 Checkbox key và cho phép hostname Pages.
5. Tạo Cloudflare Worker bằng nội dung `captcha-worker.js`, tạo/bind KV namespace `USERS_KV`, rồi cấu hình biến:

   - `ALLOWED_ORIGIN`: ví dụ `https://dungcaad.github.io`.
   - `ALLOWED_HOSTNAME`: ví dụ `dungcaad.github.io`.
   - `GOOGLE_CLIENT_ID`: cùng OAuth Client ID dùng ở frontend.
   - `GOOGLE_SHEET_ID`: ID trong link Google Sheet.
   - `STUDENTS_GID`: `0` cho tab dữ liệu hiện tại.

   Đặt các giá trị sau dưới dạng **Worker Secrets**:

   - `RECAPTCHA_SECRET`: secret key của reCAPTCHA.
   - `CAPTCHA_TICKET_SECRET`: chuỗi ngẫu nhiên dài để ký vé CAPTCHA.
   - `GOOGLE_SERVICE_ACCOUNT_JSON`: nội dung JSON key của service account.

6. Trong `app.js`, điền `googleClientId`, `workerUrl` (URL Worker gốc, không thêm path) và `recaptchaSiteKey`.

Không đưa service account JSON, reCAPTCHA secret, hay CSV user vào GitHub. Google OAuth phía trình duyệt chỉ xác thực danh tính; quyền đọc Sheet và lọc theo user do Worker đảm nhiệm.

## Đưa giao diện lên GitHub Pages

Trong repository, mở **Settings → Pages**, chọn **Deploy from a branch**, nhánh `main`, thư mục `/ (root)`, rồi lưu. Trang sẽ xuất hiện tại `https://dungcaad.github.io/Call/` sau khi GitHub hoàn tất build.

## Lưu trạng thái gọi

Trạng thái gọi và ghi chú lưu trong `localStorage` riêng theo `user_id` trên trình duyệt hiện tại; chúng không đồng bộ giữa các thiết bị. Danh sách và số điện thoại chỉ được Worker trả về sau khi xác thực Gmail, CAPTCHA, vai trò và quyền của dòng.
