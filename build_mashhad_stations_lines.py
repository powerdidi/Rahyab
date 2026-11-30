#!/usr/bin/env python3
"""build_mashhad_stations_lines.py
سازنده‌ی محلی data/mashhad_stations_lines.json (جایگزین وب‌سرویس
aidev.mashhad.ir/GetStationsWithLines). این اسکریپت مستقل، خروجی محلی را
از ترکیب دو سرویس موجود می‌سازد:

  ۱) فهرست ایستگاه‌ها:
     GET https://rtpisservice.mashhad.ir/shahreman-temp-api/stations.json
     نمونه‌ی هر ایستگاه:
       {"id":"2043","station_code":"1720","name":"اول جاده شانديز","long":59.44121,"lat":36.34929}

  ۲) خطوط عبوری هر ایستگاه:
     POST https://rtpisservice.mashhad.ir/ETA_Service.svc/json/Get_Lines
     بدنه: {"Station_Number": <station_code>, "username": <.env>, "password": <.env>}

منطق:
  - همه‌ی ایستگاه‌ها از stations.json دریافت می‌شوند.
  - برای هر ایستگاه، station_code استخراج → فراخوانی Get_Lines.
  - شماره‌ی خطوط از پاسخ Get_Lines استخراج → فیلد d (رشته‌ی جدا‌شده با کاما).
  - تمام فیلدهای اصلی ایستگاه بدون تغییر حفظ + افزودن d.
  - خروجی: آرایه‌ی JSON در data/mashhad_stations_lines.json.

اجرا (از پوشه‌ی پروژه):
  python build_mashhad_stations_lines.py
اعتبار از .env: MASHHAD_RTPPI_USER و MASHHAD_RTPPI_PASS
"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from dotenv import load_dotenv
load_dotenv(os.path.join(HERE, ".env"))

USER = os.environ.get("MASHHAD_RTPPI_USER", "")
PASS = os.environ.get("MASHHAD_RTPPI_PASS", "")

# بازاستفاده‌ی منطق اثبات‌شده‌ی app (درخواست Get_Lines، استخراج خطوط، نشست HTTP
# با trust_env=False و فرمت دقیق پارامترها). app سرور را راه‌اندازی نمی‌کند
# (app.run زیر if __name__ == "__main__" است).
import app
app.ETA_USER = USER
app.ETA_PASS = PASS

OUT = os.path.join(HERE, "data", "mashhad_stations_lines.json")


def fetch_stations():
    """دریافت فهرست خام ایستگاه‌ها از stations.json."""
    resp = app._session.get(app.STATIONS_URL, timeout=15,
                            headers={"User-Agent": "rahayab/1.0"})
    resp.raise_for_status()
    raw = resp.json()
    items = app._extract_list(raw, "stations")
    return items if isinstance(items, list) else []


def line_numbers_for(station_code):
    """فراخوانی Get_Lines برای یک station_code → لیست شماره‌ی خطوط (str)."""
    try:
        raw = app._call_eta("Get_Lines", station_code)
    except Exception as e:
        print(f"  [هشدار] Get_Lines station={station_code}: {e}", file=sys.stderr)
        return []
    return [ln["num"] for ln in app._normalize_lines(raw) if ln.get("num")]


def main():
    if not USER or not PASS:
        print("خطا: اعتبار وب‌سرویس در .env نیست. MASHHAD_RTPPI_USER و "
              "MASHHAD_RTPPI_PASS را در .env تنظیم کنید.", file=sys.stderr)
        sys.exit(1)

    stations = fetch_stations()
    if not stations:
        print("خطا: stations.json خالی یا نامعتبر.", file=sys.stderr)
        sys.exit(1)
    print(f"ایستگاه‌ها: {len(stations)} دریافت شد. دریافت خطوط عبوری...")

    out = []
    for i, st in enumerate(stations, 1):
        if not isinstance(st, dict):
            continue
        code = app._first_str(st, [
            "station_code", "StationCode", "stationCode", "code", "Code", "id",
        ])
        nums = line_numbers_for(code) if code else []
        item = dict(st)              # حفظ تمام فیلدهای اصلی بدون تغییر
        item["d"] = ",".join(nums)   # خطوط عبوری (رشته‌ی جدا‌شده با کاما)
        out.append(item)
        if i % 50 == 0 or i == len(stations):
            print(f"  پیشرفت: {i}/{len(stations)}")
        time.sleep(0.05)             # فشار مودبانه روی سرویس

    os.makedirs(os.path.join(HERE, "data"), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print(f"ذخیره شد: {OUT}  ({len(out)} ایستگاه)")
    if out:
        print("نمونه‌ی اول:", json.dumps(out[0], ensure_ascii=False))


if __name__ == "__main__":
    main()
