# Gọi nhắc nhở sinh viên

Ứng dụng chạy bằng HTML, CSS và JavaScript thuần. GitHub Pages host giao diện; một Cloudflare Worker nhỏ xác minh reCAPTCHA ở phía máy chủ. Google Sheets được đọc trực tiếp trong trình duyệt sau khi người dùng đăng nhập Google và cấp quyền chỉ xem.

## Cấu hình Google Sheets và đăng nhập Google

1. Trong Google Cloud Console, bật Google Sheets API và tạo OAuth Client ID loại Web application.
2. Thêm JavaScript origin `https://dungcaad.github.io` (hoặc origin của domain GitHub Pages/custom domain).
3. Cấu hình consent screen. Khi ứng dụng ở trạng thái Testing, thêm các tài khoản đăng nhập vào danh sách test users.
4. Điền Client ID vào `CONFIG.googleClientId` trong `index.html`. Client ID là giá trị công khai; không đặt client secret trong file web.
5. Tài khoản Google đăng nhập cần có quyền xem sheet. Ứng dụng xin scope `spreadsheets.readonly` và đọc tab có `gid=0`. Scope này là quyền xem các Google Sheets của tài khoản; mã ứng dụng chỉ gọi API cho Sheet ID đã cấu hình. Google phân loại scope này là nhạy cảm, nên app công khai có thể cần được Google xác minh.

## Cấu hình CAPTCHA

1. Tạo reCAPTCHA v2 Checkbox key và cho phép hostname GitHub Pages của bạn.
2. Tạo Cloudflare Worker bằng nội dung trong `captcha-worker.js`.
3. Trong phần Variables/Secrets của Worker, đặt:
   - `ALLOWED_ORIGIN`: ví dụ `https://dungcaad.github.io`.
   - `ALLOWED_HOSTNAME`: ví dụ `dungcaad.github.io`.
   - `RECAPTCHA_SECRET`: secret key của reCAPTCHA (đặt dưới dạng secret, không ghi vào mã nguồn).
4. Điền site key vào `CONFIG.recaptchaSiteKey` và URL Worker vào `CONFIG.captchaVerifyUrl` trong `index.html`.

Worker chỉ chấp nhận request từ origin đã cấu hình và gửi CAPTCHA token lên Google để xác minh. Không dùng checkbox chỉ chạy ở trình duyệt để bảo vệ luồng đăng nhập.

## Đưa giao diện lên GitHub Pages

Trong repository, mở **Settings → Pages**, chọn **Deploy from a branch**, chọn nhánh `main` và thư mục `/ (root)`, rồi lưu. Trang sẽ xuất hiện tại `https://dungcaad.github.io/Call/` sau khi GitHub hoàn tất build.

## Lưu trạng thái gọi

Trạng thái đã gọi và ghi chú được lưu trong `localStorage` của trình duyệt hiện tại, không đồng bộ giữa các thiết bị. Danh sách sinh viên luôn được tải từ Google Sheet khi đăng nhập.
