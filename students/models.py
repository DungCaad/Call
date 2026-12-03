from django.db import models


class Student(models.Model):
    student_id = models.CharField("Mã sinh viên", max_length=40, unique=True)
    full_name = models.CharField("Họ tên", max_length=200)
    phone = models.CharField("Số điện thoại", max_length=30)
    reminder = models.TextField("Nội dung cần nhắc", blank=True, default="Không có")
    source_note = models.TextField("Ghi chú từ danh sách", blank=True)
    active = models.BooleanField("Đang có trong sheet", default=True)
    called = models.BooleanField("Đã gọi", default=False)
    call_note = models.TextField("Ghi chú cuộc gọi", blank=True)

    class Meta:
        ordering = ["student_id"]
        verbose_name = "Sinh viên"
        verbose_name_plural = "Sinh viên"

    def __str__(self):
        return f"{self.student_id} - {self.full_name}"
