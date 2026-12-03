import csv
import re
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from students.models import Student


class Command(BaseCommand):
    help = "Import or refresh students from danhsach.csv without overwriting call status or notes."

    def add_arguments(self, parser):
        parser.add_argument("csv_path", nargs="?", default="danhsach.csv")

    def handle(self, *args, **options):
        csv_path = Path(options["csv_path"])
        if not csv_path.is_absolute():
            csv_path = Path.cwd() / csv_path
        if not csv_path.is_file():
            raise CommandError(f"CSV file not found: {csv_path}")

        created_count = updated_count = skipped_count = 0
        with csv_path.open("r", encoding="utf-8-sig", newline="") as csv_file:
            reader = csv.DictReader(csv_file)
            required_headers = {"Đã gọi", "Mã SV", "Họ và tên lót", "Tên", "Điện thoại di động"}
            if not reader.fieldnames or not required_headers.issubset(reader.fieldnames):
                raise CommandError("CSV is missing one or more required Vietnamese column headers.")

            for row in reader:
                student_id = (row.get("Mã SV") or "").strip()
                digits = re.sub(r"\D", "", row.get("Điện thoại di động") or "")
                if not student_id or not digits:
                    skipped_count += 1
                    continue
                phone = digits if digits.startswith("0") else f"0{digits}"
                full_name = " ".join(filter(None, [
                    (row.get("Họ và tên lót") or "").strip(),
                    (row.get("Tên") or "").strip(),
                ]))
                reminder = (row.get("Nội dung cần nhắc nhở") or "").strip() or "Không có"
                source_note = " • ".join(filter(None, [
                    (row.get("Kiểm tra dữ liệu") or "").strip(),
                    (row.get("Ghi chú") or "").strip(),
                ]))
                defaults = {
                    "full_name": full_name,
                    "phone": phone,
                    "reminder": reminder,
                    "source_note": source_note,
                }
                student, created = Student.objects.get_or_create(
                    student_id=student_id,
                    defaults={**defaults, "called": (row.get("Đã gọi") or "").strip().upper() == "TRUE"},
                )
                if created:
                    created_count += 1
                else:
                    for field, value in defaults.items():
                        setattr(student, field, value)
                    student.save(update_fields=list(defaults))
                    updated_count += 1

        self.stdout.write(self.style.SUCCESS(
            f"Import complete: {created_count} added, {updated_count} refreshed, {skipped_count} skipped."
        ))
