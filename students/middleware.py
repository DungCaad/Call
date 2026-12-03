import time

from django.shortcuts import redirect


class CaptchaBeforeGoogleLoginMiddleware:
    """Chỉ cho bắt đầu Google OAuth sau khi CAPTCHA được máy chủ xác nhận."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.path == "/accounts/google/login/":
            allowed_until = request.session.get("captcha_passed_until", 0)
            if allowed_until < int(time.time()):
                return redirect("captcha-login")
        return self.get_response(request)
