# Gọi nhắc nhở sinh viên

Ứng dụng Django đọc danh sách trực tiếp từ tab Google Sheets đã cấu hình. Trước khi mở giao diện gọi điện, người dùng phải xác nhận CAPTCHA rồi đăng nhập Google. Trạng thái gọi và ghi chú cuộc gọi được lưu trong SQLite; dữ liệu sinh viên và nhắc nhở được đồng bộ từ sheet mỗi khi mở trang.

## Cấu hình Google và CAPTCHA

1. Trong Google Cloud Console, bật Google Sheets API và tạo OAuth Client ID kiểu Web application.
2. Thêm redirect URI `http://127.0.0.1:8000/accounts/google/login/callback/` khi chạy thử. Khi triển khai, thêm `https://TEN-MIEN/accounts/google/login/callback/`.
3. Cấu hình màn hình đồng ý OAuth và thêm tài khoản đăng nhập vào danh sách test users nếu ứng dụng còn ở chế độ Testing. Ứng dụng xin quyền `spreadsheets.readonly`; không cần công khai sheet. Tài khoản Google đăng nhập cần có quyền xem sheet.
4. Tạo reCAPTCHA v2 Checkbox key cho đúng hostname (localhost khi chạy thử và tên miền khi triển khai).
5. Sao chép `.env.example` thành `.env` và điền OAuth client ID/secret cùng hai khóa reCAPTCHA. Không commit `.env`.
6. `GOOGLE_ALLOWED_EMAILS` có thể giới hạn quyền vào app theo danh sách email, phân tách bằng dấu phẩy. Để trống thì cho phép tài khoản Google bất kỳ có quyền xem sheet.

## Chạy lần đầu

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python manage.py migrate
python manage.py runserver
```

Mở http://127.0.0.1:8000. Sau khi CAPTCHA được xác nhận, đăng nhập bằng Google và chấp thuận quyền xem sheet.

## Mở từ điện thoại trong cùng mạng Wi-Fi

Thêm IP nội bộ máy tính vào `DJANGO_ALLOWED_HOSTS`, ví dụ `localhost,127.0.0.1,192.168.1.10`, đăng ký redirect URI tương ứng trong Google Cloud (nên dùng HTTPS khi triển khai), rồi chạy:

```powershell
python manage.py runserver 0.0.0.0:8000
```

SQLite nằm ở `db.sqlite3` và không được đưa lên Git. Sao lưu file này để giữ trạng thái gọi và ghi chú.
