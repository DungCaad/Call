from django.contrib.auth.signals import user_logged_in
from django.dispatch import receiver


@receiver(user_logged_in)
def clear_captcha_gate_after_login(sender, request, user, **kwargs):
    if request:
        request.session.pop("captcha_passed_until", None)
