from allauth.socialaccount.adapter import DefaultSocialAccountAdapter
from django.conf import settings
from django.core.exceptions import PermissionDenied


class AllowedGoogleAccountAdapter(DefaultSocialAccountAdapter):
    def is_open_for_signup(self, request, sociallogin):
        allowed_emails = settings.GOOGLE_ALLOWED_EMAILS
        email = (sociallogin.user.email or "").lower()
        if allowed_emails and email not in allowed_emails:
            raise PermissionDenied("Tài khoản Google này chưa được cấp quyền.")
        return True
