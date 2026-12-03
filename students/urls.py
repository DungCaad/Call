from django.urls import path

from . import views


urlpatterns = [
    path("", views.index, name="student-list"),
    path("api/students/<str:student_id>/", views.update_student, name="student-update"),
]
