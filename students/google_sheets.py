import json
from datetime import timedelta
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

from allauth.socialaccount.models import SocialToken
from django.conf import settings
from django.db import transaction
from django.utils import timezone

from .models import Student


class GoogleSheetError(Exception):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


def _google_get(url, access_token):
    request = Request(url, headers={"Authorization": f"Bearer {access_token}"})
    try:
        with urlopen(request, timeout=15) as response:
            return json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        if error.code == 401:
            raise GoogleSheetError("Phiên Google đã hết hạn.", status=401) from error
        if error.code == 403:
            raise GoogleSheetError("Tài khoản Google này chưa có quyền xem bảng tính đã liên kết.", status=403) from error
        raise GoogleSheetError(f"Google Sheets API trả về lỗi HTTP {error.code}.") from error
    except (URLError, TimeoutError, json.JSONDecodeError) as error:
        raise GoogleSheetError("Không kết nối được Google Sheets. Vui lòng thử tải lại trang.") from error


def _get_rows(access_token):
    api_root = "https://sheets.googleapis.com/v4/spreadsheets/"
    metadata = _google_get(
        f"{api_root}{settings.GOOGLE_SHEET_ID}?fields=sheets.properties(sheetId,title)",
        access_token,
    )
    target_gid = settings.GOOGLE_SHEET_GID
    sheet = next((item["properties"] for item in metadata.get("sheets", []) if item["properties"].get("sheetId") == target_gid), None)
    if not sheet:
        raise GoogleSheetError(f"Không tìm thấy tab gid={target_gid} trong bảng tính.")
    range_name = quote(f"'{sheet['title'].replace(chr(39), chr(39) * 2)}'!A:O", safe="'!:*")
    payload = _google_get(f"{api_root}{settings.GOOGLE_SHEET_ID}/values/{range_name}", access_token)
    values = payload.get("values", [])
    if not values:
        raise GoogleSheetError("Tab Google Sheets đang trống.")
    return values


def _cell(row, header_indexes, name):
    index = header_indexes.get(name)
    return str(row[index]).strip() if index is not None and index < len(row) and row[index] is not None else ""


def _refresh_token(social_token):
    if not social_token.token_secret:
        raise GoogleSheetError("Phiên Google đã hết hạn. Hãy đăng xuất rồi đăng nhập lại để cấp quyền đọc Google Sheets.")
    data = urlencode({
        "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
        "client_secret": settings.GOOGLE_OAUTH_CLIENT_SECRET,
        "refresh_token": social_token.token_secret,
        "grant_type": "refresh_token",
    }).encode("utf-8")
    request = Request("https://oauth2.googleapis.com/token", data=data)
    try:
        with urlopen(request, timeout=10) as response:
            token_data = json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
        raise GoogleSheetError("Không làm mới được quyền Google. Hãy đăng xuất rồi đăng nhập lại.") from error
    social_token.token = token_data["access_token"]
    social_token.expires_at = timezone.now() + timedelta(seconds=int(token_data.get("expires_in", 3600)))
    social_token.save(update_fields=["token", "expires_at"])
    return social_token.token


def sync_students_from_google(user):
    social_token = SocialToken.objects.filter(account__user=user, account__provider="google").first()
    if not social_token or not social_token.token:
        raise GoogleSheetError("Không tìm thấy quyền Google Sheets. Hãy đăng xuất rồi đăng nhập Google lại.")
    access_token = social_token.token
    if social_token.expires_at and social_token.expires_at <= timezone.now() + timedelta(minutes=2):
        access_token = _refresh_token(social_token)
    try:
        rows = _get_rows(access_token)
    except GoogleSheetError as error:
        if error.status != 401:
            raise
        rows = _get_rows(_refresh_token(social_token))
    headers = [str(value).strip() for value in rows[0]]
    required = {"Đã gọi", "Mã SV", "Họ và tên lót", "Tên", "Điện thoại di động"}
    missing = required.difference(headers)
    if missing:
        raise GoogleSheetError("Tab dữ liệu thiếu các cột bắt buộc: " + ", ".join(sorted(missing)))
    indexes = {name: index for index, name in enumerate(headers)}
    with transaction.atomic():
        Student.objects.update(active=False)
        for row in rows[1:]:
            student_id = _cell(row, indexes, "Mã SV")
            digits = "".join(char for char in _cell(row, indexes, "Điện thoại di động") if char.isdigit())
            if not student_id or not digits:
                continue
            phone = digits if digits.startswith("0") else f"0{digits}"
            full_name = " ".join(filter(None, [_cell(row, indexes, "Họ và tên lót"), _cell(row, indexes, "Tên")]))
            reminder = _cell(row, indexes, "Nội dung cần nhắc nhở") or "Không có"
            source_note = " • ".join(filter(None, [_cell(row, indexes, "Kiểm tra dữ liệu"), _cell(row, indexes, "Ghi chú")]))
            student, created = Student.objects.get_or_create(
                student_id=student_id,
                defaults={
                    "full_name": full_name,
                    "phone": phone,
                    "reminder": reminder,
                    "source_note": source_note,
                    "active": True,
                    "called": _cell(row, indexes, "Đã gọi").upper() == "TRUE",
                },
            )
            if not created:
                student.full_name = full_name
                student.phone = phone
                student.reminder = reminder
                student.source_note = source_note
                student.active = True
                student.save(update_fields=["full_name", "phone", "reminder", "source_note", "active"])
