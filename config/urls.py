from django.contrib import admin
from django.urls import include, path

from students import views as student_views


urlpatterns = [
    path("admin/", admin.site.urls),
    path("login/", student_views.captcha_login, name="captcha-login"),
    path("login/captcha/", student_views.verify_captcha, name="captcha-verify"),
    path("logout/", student_views.logout_view, name="logout"),
    path("accounts/", include("allauth.urls")),
    path("", include("students.urls")),
]
