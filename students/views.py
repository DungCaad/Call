import json
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from allauth.socialaccount.models import SocialAccount
from django.conf import settings
from django.http import JsonResponse
from django.contrib.auth import logout
from django.shortcuts import get_object_or_404, redirect, render
from django.views.decorators.http import require_POST

from .google_sheets import GoogleSheetError, sync_students_from_google
from .models import Student


def _has_google_identity(user):
    return SocialAccount.objects.filter(user=user, provider="google").exists()


def captcha_login(request):
    if request.user.is_authenticated and _has_google_identity(request.user):
        return redirect("student-list")
    return render(request, "students/login.html", {
        "site_key": settings.RECAPTCHA_SITE_KEY,
        "captcha_configured": bool(settings.RECAPTCHA_SITE_KEY and settings.RECAPTCHA_SECRET_KEY),
        "next_url": request.GET.get("next", "/"),
    })


@require_POST
def verify_captcha(request):
    if request.user.is_authenticated:
        return JsonResponse({"ok": True, "next": "/"})
    if not settings.RECAPTCHA_SECRET_KEY:
        return JsonResponse({"error": "Chưa cấu hình CAPTCHA cho ứng dụng."}, status=503)
    captcha_token = request.POST.get("g-recaptcha-response", "")
    if not captcha_token:
        return JsonResponse({"error": "Vui lòng xác nhận CAPTCHA."}, status=400)

    verification_data = urlencode({
        "secret": settings.RECAPTCHA_SECRET_KEY,
        "response": captcha_token,
        "remoteip": request.META.get("REMOTE_ADDR", ""),
    }).encode("utf-8")
    verification_request = Request(
        "https://www.google.com/recaptcha/api/siteverify",
        data=verification_data,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    try:
        with urlopen(verification_request, timeout=8) as response:
            verification = json.loads(response.read().decode("utf-8"))
    except Exception:
        return JsonResponse({"error": "Không xác minh được CAPTCHA. Vui lòng thử lại."}, status=502)
    if not verification.get("success"):
        return JsonResponse({"error": "CAPTCHA không hợp lệ hoặc đã hết hạn."}, status=400)

    request.session["captcha_passed_until"] = int(time.time()) + 300
    request.session["login_next"] = "/"
    return JsonResponse({"ok": True, "next": "/accounts/google/login/"})


@require_POST
def logout_view(request):
    logout(request)
    return redirect("captcha-login")


def index(request):
    if not request.user.is_authenticated:
        return redirect("captcha-login")
    if not _has_google_identity(request.user):
        logout(request)
        return redirect("captcha-login")
    allowed_emails = settings.GOOGLE_ALLOWED_EMAILS
    if allowed_emails and request.user.email.lower() not in allowed_emails:
        logout(request)
        return redirect("captcha-login")
    try:
        sync_students_from_google(request.user)
    except GoogleSheetError as error:
        return render(request, "students/sheet_error.html", {"error_message": str(error)}, status=503)
    # Nhóm nút lọc danh sách sinh viên.
    filter_options = [
        # Nút hiển thị toàn bộ sinh viên.
        {"id": "all", "label": "Tất cả", "active": True},
        # Nút chỉ hiển thị sinh viên chưa gọi.
        {"id": "uncalled", "label": "Chưa gọi", "active": False},
        # Nút chỉ hiển thị sinh viên đã gọi.
        {"id": "called", "label": "Đã gọi", "active": False},
    ]
    students = [
        {
            "student_id": student.student_id,
            "full_name": student.full_name,
            "phone": student.phone,
            "reminder": student.reminder or "Không có",
            "source_note": student.source_note,
            "called": student.called,
            "call_note": student.call_note or student.source_note,
        }
        for student in Student.objects.filter(active=True)
    ]
    return render(request, "students/index.html", {
        "students": students,
        "filter_options": filter_options,
    })


@require_POST
def update_student(request, student_id):
    if not request.user.is_authenticated:
        return JsonResponse({"error": "Vui lòng đăng nhập lại."}, status=401)
    if not _has_google_identity(request.user):
        return JsonResponse({"error": "Cần đăng nhập bằng Google để thao tác."}, status=403)
    if settings.GOOGLE_ALLOWED_EMAILS and request.user.email.lower() not in settings.GOOGLE_ALLOWED_EMAILS:
        return JsonResponse({"error": "Tài khoản này chưa được cấp quyền."}, status=403)
    try:
        payload = json.loads(request.body or "{}")
    except (json.JSONDecodeError, UnicodeDecodeError):
        return JsonResponse({"error": "Dữ liệu gửi lên không hợp lệ."}, status=400)

    if not isinstance(payload, dict):
        return JsonResponse({"error": "Dữ liệu gửi lên không hợp lệ."}, status=400)

    student = get_object_or_404(Student, student_id=student_id, active=True)
    changed = False
    if "called" in payload and isinstance(payload["called"], bool):
        student.called = payload["called"]
        changed = True
    if "call_note" in payload and isinstance(payload["call_note"], str):
        student.call_note = payload["call_note"][:10000]
        changed = True
    if not changed:
        return JsonResponse({"error": "Không có trường hợp lệ để cập nhật."}, status=400)

    student.save(update_fields=[field for field in ("called", "call_note") if field in payload])
    return JsonResponse({"student_id": student.student_id, "called": student.called, "call_note": student.call_note})
