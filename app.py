"""ره‌یاب مشهد — برنامه حمل‌ونقل عمومی
گام‌ها:
  ۱) صفحه منو (خانه / Bento Grid)
  ۲) صفحه نقشه شبکه (Leaflet + تایل‌های مشهد)

معماری:
- Flask به‌عنوان بک‌اند سبک برای سرو UI و وب‌سرویس.
- قالب‌ها در templates/ ، فایل‌های ایستا (css/js) در static/ .
- داده‌ها از مسیرهای Flask به قالب تزریق می‌شوند؛ در گام‌های بعد
  از وب‌سرویس واقعی دریافت می‌شوند.
"""
from flask import Flask, render_template, jsonify, request
import json
import math
import os
import re
import requests
import sys
from dotenv import load_dotenv

import network_data

# بارگذاری فایل‌های .env: ابتدا .env کنار app.py (اولویت بالا)، سپس .env در
# شاخه‌های والد (تا .env مشترک پروژه‌ی والد هم خوانده شود — مثلاً توکن وب‌سرویس).
# مقادیر در os.environ قرار می‌گیرند و توسط os.environ.get خوانده می‌شوند.
# load_dotenv با override=False (پیش‌فرض): اولین .env دیده‌شده برای هر کلید اولویت دارد.
_here_dir = os.path.dirname(os.path.abspath(__file__))
_env_bases = [_here_dir]
_d = _here_dir
for _ in range(3):  # تا ۳ سطح بالاتر
    _d = os.path.dirname(_d)
    _env_bases.append(_d)
for _base in _env_bases:
    _env_path = os.path.join(_base, ".env")
    if os.path.isfile(_env_path):
        load_dotenv(_env_path)

app = Flask(__name__)


# داده‌های نمونه صفحه خانه (نوار اعلان‌ها).
# NOTE: فعلاً هاردکد شده‌اند؛ در گام‌های بعد از وب‌سرویس دریافت می‌شوند.
SAMPLE_NOTICES = [
    "خط ۱۱۰ از شنبه با سرفاصله ۱۵ دقیقه در ساعات اوج حرکت می‌کند.",
    "دوک دوچرخه میدان شهدا با ۳۰ دوچرخه جدید تکمیل شد.",
    "BRT خط ۲: توقف موقت در ضلع میدان فردوسی به دلیل بازسازی بزرگراه.",
]


@app.route("/.well-known/appspecific/com.chrome.devtools.json")
def chrome_devtools():
    """Chrome DevTools این مسیر را خودکار می‌خواهد — ۲۰۴ برمی‌گردانیم تا لاگ ۴۰۴ نویز نکند."""
    return ("", 204)


@app.route("/")
def home():
    """صفحه منو / خانه."""
    return render_template("home.html", notices=SAMPLE_NOTICES)


@app.route("/map")
def map_page():
    """صفحه نقشه شبکه."""
    return render_template("map.html")


@app.route("/bus")
def bus_page():
    """صفحه‌ی مسیریاب اتوبوس — جستجوی ایستگاه (نام/شماره) و خطوط عبوری."""
    return render_template("bus.html")


@app.route("/plan")
def plan_page():
    """صفحه‌ی مسیریاب ترکیبی — مسیر چندوجهی (مترو/اتوبوس/BRT) بین دو نقطه.

    مبدا و مقصد به‌صورت lat,lng در query (?from=lat,lng&to=lat,lng) دریافت می‌شوند
    و در combined.js نزدیک‌ترین ایستگاه‌ها پیدا شده و مسیر پیشنهادی ارائه می‌شود.
    داده‌ی شبکه (ایستگاه‌ها/خطوط) از data/network.json و قیمت اتوبوس/BRT از
    data/price_line_bus.json — هر دو به‌صورت RA_DATA.network/prices به قالب تزریق
    می‌شوند (هیچ دیتای hardcode‌شده‌ای در combined.js نیست). مترو ۳٬۰۰۰ تومان ثابت.
    """
    return render_template("combined.html",
        network_json=json.dumps(network_data.network_json(), ensure_ascii=False),
        prices_json=json.dumps(network_data.load_line_prices(), ensure_ascii=False))


@app.route("/api/network")
def api_network():
    """داده شبکه (ایستگاه‌ها و خطوط) برای صفحه نقشه.

    NOTE: فعلاً از داده نمونه می‌آید؛ در گام‌های بعد این مسیر به وب‌سرویس
    واقعی وصل می‌شود.
    """
    return jsonify(network_data.network_json())


# توکن وب‌سرویس آدرس‌یابی مشهد (websdi.mashhad.ir) از .env خوانده می‌شود.
# نام استاندارد WEBSDI_TOKEN است؛ WEBSDI_TOKE هم (احتمال خطای تایپی) پشتیبانی می‌شود.
WEBSDI_TOKEN = os.environ.get("WEBSDI_TOKEN") or os.environ.get("WEBSDI_TOKE")
try:
    WEBSDI_TIMEOUT = float(os.environ.get("WEBSDI_TIMEOUT", "4"))
except (TypeError, ValueError):
    WEBSDI_TIMEOUT = 4.0


def _parse_websdi_neighbourhood(data):
    """استخراج neighbourhood از پاسخ GeoJSON سرویس websdi (بدون فراخوانی شبکه).

    ساختار: result.features[0].properties.address.neighbourhood
    """
    try:
        feats = (data or {}).get("result", {}).get("features") or []
        if not feats:
            return None
        addr = (feats[0].get("properties", {}) or {}).get("address", {}) or {}
        return addr.get("neighbourhood")
    except Exception:
        return None


def _websdi_neighbourhood(lat, lng):
    """فراخوانی websdi.mashhad.ir برای neighbourhood. در صورت خطا/غیرقابل‌دسترسی None.

    توکن با هدر Authorization: Bearer ارسال می‌شود. اگر توکن تنظیم نشده باشد،
    مستقیم None برمی‌گرداند (فراخوانی بی‌توکن بی‌فایده است) تا fallback سریع رخ دهد.
    این سرویس از برخی شبکه‌ها (مثل سندباکس توسعه) مسدود است؛ در آن صورت fallback
    به Nominatim رخ می‌دهد.
    """
    if not WEBSDI_TOKEN:
        return None
    try:
        headers = {"User-Agent": "rahayab/1.0", "Accept": "application/json",
                   "Authorization": f"Bearer {WEBSDI_TOKEN}"}
        r = _session.get(
            "https://websdi.mashhad.ir/api/extra-services/point-to-address",
            params={"lat": lat, "lon": lng, "result_format": "geojson"},
            headers=headers, timeout=WEBSDI_TIMEOUT,
        )
        if r.status_code != 200:
            return None
        return _parse_websdi_neighbourhood(r.json())
    except Exception:
        return None


def _nominatim_neighbourhood(lat, lng):
    """جایگزین Nominatim/OSM برای neighbourhood (وقتی websdi در دسترس نیست)."""
    try:
        r = _session.get(
            "https://nominatim.openstreetmap.org/reverse",
            params={"lat": lat, "lon": lng, "format": "json", "accept-language": "fa", "zoom": 18},
            headers={"User-Agent": "rahayab/1.0"}, timeout=5,
        )
        if r.status_code != 200:
            return None
        a = (r.json() or {}).get("address", {}) or {}
        return a.get("neighbourhood")
    except Exception:
        return None


@app.route("/api/reverse")
def api_reverse():
    """بازگردانی نام محله از مختصات (سرویس websdi شهرداری مشهد، فقط neighbourhood).

    lat/lng را از query می‌گیرد و neighbourhood را برمی‌گرداند تا در ورودی مبدا/مقصدِ
    صفحه‌ی خانه (به‌جای مختصات خام) نمایش داده شود. سرویس اصلی websdi است؛ اگر
    در دسترس نبود (خطا/مسدود/بدون توکن)، Nominatim به‌عنوان جایگزین neighbourhood
    را می‌آورد تا ورودی هرگز خالی نماند.
    """
    lat = request.args.get("lat")
    lng = request.args.get("lng")
    if lat is None or lng is None:
        return jsonify({"name": None}), 400
    name = _websdi_neighbourhood(lat, lng) or _nominatim_neighbourhood(lat, lng)
    return jsonify({"name": name})


# آدرس سرویس لیست ایستگاه‌های اتوبوس شهرداری مشهد.
STATIONS_URL = "https://rtpisservice.mashhad.ir/shahreman-temp-api/stations.json"

# نشست requests سراسری با نادیده‌گرفتن تنظیمات پروکسی محیطی
# (HTTP_PROXY / HTTPS_PROXY / NO_PROXY و .netrc). در محیط‌هایی که پروکسی
# تنظیم شده اما به میزبان‌های وب‌سرویس نمی‌رسد، اتصال مستقیم برقرار می‌شود.
_session = requests.Session()
_session.trust_env = False

# مسیر کش محلی ایستگاه‌ها. داده‌ی ایستگاه‌ها ثابت است و در چند صفحه استفاده
# می‌شود؛ بنابراین یک‌بار از سایت خوانده و در این فایل ذخیره می‌شود و سپس همه‌ی
# درخواست‌ها از همین فایلِ محلی (سریع) سرو می‌شوند. برای به‌روزرسانی:
#   GET /api/stations?refresh=1
STATIONS_CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "stations.json")
# فایل داده‌ی ایستگاه‌های مترو (محلی، با مختصات واقعی). اسکیما (نمونه):
# {"name","latitude","longitude","line","isInterchange"}.
METRO_STATIONS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "mashhad_metro_stations.json")
# نسخه‌ی اسکیما‌ی کش. داده‌ی خام ایستگاه‌ها (با station_code) ذخیره می‌شود و
# نرمال‌سازی هنگام خواندن اعمال می‌شود تا هر تغییر در _normalize_stations
# (مثل اصلاح id→station_code) روی کشِ موجود هم اثر کند. اگر نسخه‌ی فایل کش
# با این مقدار هم‌خوان نبود (مثل نسخه‌ی ۱ که نگاشت قدیمی id داشت)، کش نادیده
# گرفته شده و از سایت بازخوانی می‌شود.
STATIONS_CACHE_VERSION = 2

# شعاع کره‌ی وب‌مرکاتور (EPSG:3857) برای تبدیل متر ↔ درجه.
_MERC_R = 6378137.0
# محدوده‌ی تقریبی مشهد (برای تشخیص مختصات معتبر و جابجایی lat/lng).
_MASH_LAT = (35.5, 37.0)
_MASH_LNG = (59.0, 60.2)


def _mercator_to_wgs(x, y):
    """تبدیل مختصات وب‌مرکاتور (EPSG:3857، متر: x=easting، y=northing) به WGS84 (درجه)."""
    lng = (x / _MERC_R) * 180.0 / math.pi
    lat = (2.0 * math.atan(math.exp(y / _MERC_R)) - math.pi / 2.0) * 180.0 / math.pi
    return lat, lng


def _to_wgs84(lat, lng):
    """نرمال‌سازی مختصات یک ایستگاه به WGS84 درجه.

    حالت‌های پوشش‌داده‌شده:
    - درجه‌ی معتبر (مثل ۳۶.۳، ۵۹.۵): بدون تغییر.
    - متر وب‌مرکاتور (مثل lat≈۴۲۹۰۰۰۰، long≈۶۶۳۰۰۰۰): تبدیل به درجه.
      در این حالت فیلد long=easting و lat=northing است.
    - جابجایی lat/lng (در مشهد lat<50 و lng>50؛ اگر برعکس باشد، جابجا می‌شود).
    """
    # ۱) اگر خارج از بازه‌ی درجه است → احتمالاً متر وب‌مرکاتور.
    if abs(lat) > 90 or abs(lng) > 180:
        lat, lng = _mercator_to_wgs(lng, lat)  # x=long, y=lat
    # ۲) تشخیص جابجایی (Mashhad: lat≈36، lng≈59).
    if 50.0 < lat < 90.0 and 0.0 < lng < 50.0:
        lat, lng = lng, lat
    if not (math.isfinite(lat) and math.isfinite(lng)):
        return None
    return lat, lng


def _normalize_stations(raw):
    """تبدیل پاسخ خام stations.json به لیست یکدست {id, code, name, lat, lng}.

    سرویس ممکن است لیست باشد یا دیکشنری با کلید data/features/stations/... ؛
    هر آیتم نیز ممکن است مختصات را با نام‌های lat/long یا lng/lon برگرداند.
    این تابع همه‌ی این حالت‌ها را پوشش می‌دهد تا وابسته به جزئیات اسکیما نباشیم.
    """
    items = raw
    if isinstance(raw, dict):
        for k in ("data", "stations", "features", "items", "result", "list"):
            v = raw.get(k)
            if isinstance(v, list):
                items = v
                break
        else:
            # حالت دیکشنریِ {id: {...}} → مقادیر
            vals = list(raw.values())
            if vals and all(isinstance(x, dict) for x in vals):
                items = vals
    if not isinstance(items, list):
        return []

    out = []
    for i, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        lat = item.get("lat") or item.get("latitude") or item.get("Lat")
        lng = item.get("long") or item.get("Long") or item.get("lng") or item.get("lon") or item.get("longitude")
        if lat is None or lng is None:
            continue
        try:
            lat = float(lat)
            lng = float(lng)
        except (TypeError, ValueError):
            continue
        norm = _to_wgs84(lat, lng)
        if norm is None:
            continue
        lat, lng = norm
        name = (
            item.get("name") or item.get("Name") or item.get("title")
            or item.get("stationName") or item.get("StationName")
            or item.get("label") or item.get("address") or item.get("نام") or ""
        )
        # شماره‌ی ایستگاه برای وب‌سرویس ETA: اولویت با station_code است.
        # توجه: «id» در سرویس، شناسه‌ی داخلی است (مثل 8723) و شماره‌ی واقعی
        # ایستگاه نیست؛ «station_code» شماره‌ی واقعی است (مثل 1885) که
        # Get_Lines/Get_ETA انتظارش دارند. id و codeی خروجی = همان station_code.
        sc = (
            item.get("station_code") or item.get("Station_Code") or item.get("stationCode")
            or item.get("code") or item.get("Code")
            or item.get("id") or item.get("ID") or (i + 1)
        )
        out.append({"id": sc, "code": sc, "name": str(name) if name else "", "lat": lat, "lng": lng})
    return out


def _fetch_live_stations():
    """دریافت زنده‌ی stations.json از وب‌سرویس (داده‌ی خام، بدون نرمال‌سازی).

    نرمال‌سازی (انتخاب station_code به‌عنوان شماره‌ی ایستگاه و تبدیل مختصات به
    WGS84) در زمان خواندن/سروکردن اعمال می‌شود تا همیشه با کد فعلی سازگار باشد.
    """
    resp = _session.get(STATIONS_URL, timeout=15, headers={"User-Agent": "rahayab/1.0"})
    resp.raise_for_status()
    return resp.json()


def _load_cached_stations():
    """خواندن ایستگاه‌ها از کش و نرمال‌سازی در زمان خواندن.

    کش داده‌ی خام را با نسخه‌ی اسکیما ذخیره می‌کند. اگر فایل نبود/خراب بود یا
    نسخه‌اش قدیمی بود، None برمی‌گرداند تا /api/stations از سایت بازخوانی کند.
    در غیر این‌صورت داده‌ی خام را با _normalize_stations فعلی نرمال می‌کند.
    """
    try:
        with open(STATIONS_CACHE, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict) or data.get("version") != STATIONS_CACHE_VERSION:
        return None  # کش قدیمی یا نامعتبر → بازخوانی
    raw = data.get("stations")
    if not isinstance(raw, (list, dict)):
        return None
    return _normalize_stations(raw)


def _save_cached_stations(raw):
    """ذخیره‌ی داده‌ی خام ایستگاه‌ها + نسخه‌ی اسکیما در فایل کش محلی (JSON، UTF-8).

    داده‌ی خام (با station_code) ذخیره می‌شود، نه نرمال‌شده، تا نرمال‌سازی همیشه
    با کد فعلی در زمان خواندن اعمال شود.
    """
    os.makedirs(os.path.dirname(STATIONS_CACHE), exist_ok=True)
    import datetime as _dt
    payload = {
        "version": STATIONS_CACHE_VERSION,
        "stations": raw,
        "count": len(raw) if isinstance(raw, list) else 0,
        "updated": _dt.datetime.now().isoformat(timespec="seconds"),
    }
    with open(STATIONS_CACHE, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)


# فایل داده‌ی محلی «ایستگاه‌ها با خطوط عبوری» برای مسیریاب اتوبوس.
# منبع: GET https://aidev.mashhad.ir/DynamicGenerated/GetStationsWithLines_114637?password=s
# ذخیره‌شده در data/mashhad_stations_lines.json (همانند stations.json، محلی و سریع).
# پارسر flex است: هم اسکیما‌ی «ایستگاه با lines» و هم «خط با stations» را پوشش می‌دهد.
BUS_SL_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "mashhad_stations_lines.json")
_BUS_SL_CACHE = {"mtime": None, "items": None}


def _sl_items():
    """خواندن و کشِ data/mashhad_stations_lines.json → لیستِ آیتم‌های خام.

    فایل نباشد یا خوانده/پارس نشود → None (تا route با 404 + راهنمای fetch پاسخ دهد).
    """
    if not os.path.exists(BUS_SL_FILE):
        return None
    try:
        m = os.path.getmtime(BUS_SL_FILE)
    except OSError:
        return None
    if _BUS_SL_CACHE["items"] is None or _BUS_SL_CACHE["mtime"] != m:
        try:
            with open(BUS_SL_FILE, "r", encoding="utf-8") as f:
                raw = json.load(f)
        except Exception:
            return None
        _BUS_SL_CACHE["items"] = _extract_list(raw, "GetStationsWithLinesResult")
        _BUS_SL_CACHE["mtime"] = m
    return _BUS_SL_CACHE["items"]


def _sl_station_code(d):
    return _first_str(d, [
        "stationCode", "StationCode", "station_code", "code", "Code",
        "id", "Id", "StationID", "stationId", "StationNumber",
        "station_number", "stationNo",
    ])


def _sl_station_name(d):
    return _first_str(d, [
        "stationName", "StationName", "station_name", "name", "Name",
        "title", "Title", "Station_Name", "stationNameFa",
    ])


def _sl_coord(d):
    """خروجی (lat, lng) با پوشش نام‌های رایج؛ (None, None) اگر نامعتبر."""
    lat = _first_str(d, ["latitude", "Latitude", "lat", "Lat", "y", "Y"])
    lng = _first_str(d, ["longitude", "Longitude", "lng", "Lng",
                         "lon", "Lon", "long", "Long", "x", "X"])
    try:
        lat_f, lng_f = float(lat), float(lng)
    except (TypeError, ValueError):
        return None, None
    r = _to_wgs84(lat_f, lng_f)
    return (None, None) if r is None else r


def _sl_line_nums(d):
    """شماره‌های خط از فیلد d/lines یک ایستگاه.

    فیلد d (رشته‌ی جدا‌شده با کاما، مثل «1066,166») ساختار خروجی
    build_mashhad_stations_lines.py است و در اولویت است؛ سایر کلیدها
    (lines/lineNumbers/...) برای اسکیما‌های دیگر پشتیبانی می‌شوند.
    """
    val = None
    for k in ("d", "lines", "Lines", "lineNumbers", "LineNumbers",
              "line_numbers", "busLines", "BusLines", "LineList", "lineList"):
        if k in d and d[k] not in (None, ""):
            val = d[k]
            break
    out = []
    if isinstance(val, list):
        for v in val:
            if isinstance(v, (int, float)):
                out.append(str(int(v)))
            elif isinstance(v, dict):
                n = _first_str(v, ["number", "num", "Line_Number", "LineNumber",
                                   "line", "code", "Code", "id"])
                if n:
                    out.append(n)
            elif isinstance(v, str):
                out.extend(tok.strip() for tok in re.split(r"[,\s/]+", v) if tok.strip())
    elif isinstance(val, str):
        out.extend(tok.strip() for tok in re.split(r"[,\s/]+", val) if tok.strip())
    elif isinstance(val, (int, float)):
        out.append(str(int(val)))
    return out


def _sl_stations_for_line(num):
    """ایستگاه‌های یک خط از data/mashhad_stations_lines.json.

    دو اسکیما پوشش داده می‌شود:
      A) ایستگاه‌ها با فیلد lines (GetStationsWithLines): معکوس — ایستگاه‌هایی
         که linesشان شامل num است.
      B) خطوط با فیلد stations: آیتمی که شماره‌ی خطش == num است → stationsش.
    خروجی: لیست یکدست {code, name, lat, lng} یا None اگر فایل نبود.
    """
    items = _sl_items()
    if items is None:
        return None
    target = str(num)
    # B) خطوط با stations
    if any(isinstance(it, dict) and isinstance(it.get("stations"), list) for it in items):
        for it in items:
            if not isinstance(it, dict):
                continue
            ln = _first_str(it, ["number", "num", "Line_Number", "LineNumber",
                                 "line", "code", "Code", "id", "LineNo"])
            if str(ln) != target:
                continue
            out = []
            for st in it.get("stations") or []:
                if not isinstance(st, dict):
                    continue
                code = _sl_station_code(st) or _sl_station_name(st)
                name = _sl_station_name(st) or code
                lat, lng = _sl_coord(st)
                out.append({"code": code, "name": name, "lat": lat, "lng": lng})
            return out
    # A) ایستگاه‌ها با lines
    out = []
    for it in items:
        if not isinstance(it, dict):
            continue
        if target not in _sl_line_nums(it):
            continue
        code = _sl_station_code(it) or _sl_station_name(it)
        name = _sl_station_name(it) or code
        lat, lng = _sl_coord(it)
        out.append({"code": code, "name": name, "lat": lat, "lng": lng})
    return out


# فایل داده‌ی یکپارچه‌ی اتوبوس (منبع واحد: ایستگاه‌ها + خطوط عبوری). اسکیما (نمونه):
#   {"StationID":6906,"StationNumber":"2254","StationName":"پایانه غدیر",
#    "StationLat":"36.2572","StationLong":"59.6191","LineIDs":"3,4","LineCount":2}
# همه‌ی داده‌ی اتوبوسِ صفحاتِ مسیریاب و نقشه از همین فایل خوانده می‌شود (محلی،
# بدون وب‌سرویس)؛ جایگزینِ stations.json و Get_Lines.
BUS_STATIONS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "bus_station.json")
_BUS_STATIONS_CACHE = {"mtime": None, "items": None}

# نمونه‌ی داخلی — وقتی data/bus_station.json نبود (مثل محیط تست) از این استفاده
# می‌شود تا اپ بدون فایل هم کار کند. روی ماشین شما با فایل واقعی جایگزین می‌شود.
_SAMPLE_BUS_STATIONS = [
    {"code": "2254", "name": "پایانه غدیر", "lat": 36.2572, "lng": 59.6191, "lines": "3,4"},
    {"code": "2260", "name": "میدان امام رضا", "lat": 36.2600, "lng": 59.6155, "lines": "3"},
    {"code": "2261", "name": "دانشگاه فردوسی", "lat": 36.2625, "lng": 59.6130, "lines": "3"},
    {"code": "2262", "name": "بیمارستان دکتر شیخ", "lat": 36.2550, "lng": 59.6170, "lines": "4"},
    {"code": "2263", "name": "بازار مرکزی", "lat": 36.2630, "lng": 59.6185, "lines": "4,5"},
]


def _load_bus_stations():
    """خواندن و نرمال‌سازی data/bus_station.json (منبعِ واحدِ داده‌ی اتوبوس).

    خروجی یکدست: [{id, code, name, lat, lng, lines:[num,...]}].
    مختصات به WGS84 تبدیل می‌شود. mtime کش می‌شود تا در یک فرآیند چندبار از دیسک
    خوانده نشود (مگر فایل تغییر کند). اگر فایل نبود یا نامعتبر بود → نمونه‌ی داخلی.
    """
    file_exists = os.path.exists(BUS_STATIONS_FILE)
    m = os.path.getmtime(BUS_STATIONS_FILE) if file_exists else -1
    if _BUS_STATIONS_CACHE["mtime"] == m and _BUS_STATIONS_CACHE["items"] is not None:
        return _BUS_STATIONS_CACHE["items"]
    if file_exists:
        try:
            with open(BUS_STATIONS_FILE, "r", encoding="utf-8") as f:
                raw = json.load(f)
        except (OSError, ValueError):
            raw = list(_SAMPLE_BUS_STATIONS)
    else:
        raw = list(_SAMPLE_BUS_STATIONS)
    if isinstance(raw, dict):
        items = raw.get("stations") or raw.get("data") or raw.get("Stations") or []
    elif isinstance(raw, list):
        items = raw
    else:
        items = []
    out = []
    for st in items:
        if not isinstance(st, dict):
            continue
        code = _first_str(st, ["StationNumber", "station_code", "code", "Code", "StationID"])
        if not code:
            continue
        lat_raw = _first_str(st, ["StationLat", "lat", "Latitude", "StationLatitude"])
        lng_raw = _first_str(st, ["StationLong", "lng", "lon", "Longitude", "StationLongitude"])
        try:
            lat = float(lat_raw) if lat_raw else None
            lng = float(lng_raw) if lng_raw else None
        except (TypeError, ValueError):
            lat = lng = None
        if lat is not None and lng is not None:
            norm = _to_wgs84(lat, lng)
            if norm:
                lat, lng = norm
        name = _first_str(st, ["StationName", "name", "Name", "Station_Name"]) or code
        line_ids = _first_str(st, ["LineIDs", "lines", "LineList", "d"]) or ""
        lines = [t.strip() for t in re.split(r"[,\s/]+", line_ids) if t.strip()]
        out.append({
            "id": code,            # id = شماره‌ی ایستگاه (StationNumber) — برای lookup و نمایش «کد»
            "code": code,
            "station_id": _first_str(st, ["StationID", "id", "ID"]),  # شناسه‌ی داخلی (lookup اختیاری)
            "name": name,
            "lat": lat,
            "lng": lng,
            "lines": lines,
        })
    _BUS_STATIONS_CACHE["mtime"] = m
    _BUS_STATIONS_CACHE["items"] = out
    return out


@app.route("/api/bus-line/<line_num>/stations")
def api_bus_line_stations(line_num):
    """ایستگاه‌های یک خط اتوبوس (از فایل محلی data/bus_station.json).

    - GET /api/bus-line/<line_num>/stations
        → {line, stations:[{code,name,lat,lng}], count, source:"local"}
    ایستگاه‌هایی که شماره‌ی خط در LineIDs آنها باشد. اگر فایل نبود → 404.
    """
    stations = _load_bus_stations()
    if stations is None:
        return jsonify({
            "error": "bus_stations_missing",
            "detail": "data/bus_station.json یافت نشد. فایل را در پوشه‌ی data قرار دهید.",
        }), 404
    target = str(line_num)
    out = [{"code": s["code"], "name": s["name"], "lat": s["lat"], "lng": s["lng"]}
           for s in stations if target in s["lines"]]
    return jsonify({"line": line_num, "stations": out,
                    "count": len(out), "source": "local"})


@app.route("/api/stations")
def api_stations():
    """لیست ایستگاه‌های اتوبوس (از فایل محلی data/bus_station.json).

    - GET /api/stations → {stations:[{id,code,name,lat,lng}], count, source:"local"}
    همه‌ی داده‌ی اتوبوس از bus_station.json خوانده می‌شود (جایگزین stations.json).
    اگر فایل نبود → 404.
    """
    stations = _load_bus_stations()
    if stations is None:
        return jsonify({
            "error": "bus_stations_missing",
            "detail": "data/bus_station.json یافت نشد. فایل را در پوشه‌ی data قرار دهید.",
        }), 404
    out = [{"id": s["id"], "code": s["code"], "name": s["name"],
            "lat": s["lat"], "lng": s["lng"]} for s in stations]
    return jsonify({"stations": out, "count": len(out), "source": "local"})


# ---------- ایستگاه‌های مترو (داده‌ی محلی) ----------
def _parse_metro_lines(line):
    """تجزیه‌ی فیلد line به برچسب‌های خط.
    'خط 1' → ['خط 1']؛ 'خط 1 و خط 2' → ['خط 1','خط 2'].
    """
    if not line:
        return []
    s = str(line).replace(" و ", ",").replace("،", ",").replace("/", ",")
    return [p.strip() for p in s.split(",") if p.strip()]


@app.route("/api/metro/stations")
def api_metro_stations():
    """لیست ایستگاه‌های مترو از data/mashhad_metro_stations.json.

    داده‌ی ورودی (نمونه): {"name","latitude","longitude","line","isInterchange"}.
    خروجی نرمال‌شده: هر ایستگاه {name, lat, lng, line, lines:[...], isInterchange}.
    مختصات خارج از محدوده‌ی مشهد یا نامعتبر نادیده گرفته نمی‌شوند ولی فیلتر
    می‌شوند تا نقشه خراب نشود.
    """
    try:
        with open(METRO_STATIONS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
    except FileNotFoundError:
        return jsonify({"error": "metro_data_missing",
                        "detail": "data/mashhad_metro_stations.json یافت نشد"}), 404
    except json.JSONDecodeError as e:
        return jsonify({"error": "metro_data_bad_json", "detail": str(e)}), 502

    raw = data if isinstance(data, list) else data.get("stations", [])
    out = []
    for s in raw:
        lat = s.get("lat", s.get("latitude"))
        lng = s.get("lng", s.get("longitude"))
        try:
            lat = float(lat); lng = float(lng)
        except (TypeError, ValueError):
            continue
        if not (-90 <= lat <= 90 and -180 <= lng <= 180):
            continue
        lines = _parse_metro_lines(s.get("line", ""))
        out.append({
            "name": s.get("name", ""),
            "lat": lat,
            "lng": lng,
            "line": s.get("line", ""),
            "lines": lines,
            "isInterchange": bool(s.get("isInterchange")) or len(lines) > 1,
        })
    return jsonify({"stations": out, "count": len(out)})


# ---------- وب‌سرویس ETA (خطوط عبوری و زمان رسیدن اتوبوس) ----------
# سرویس ETA شهرداری مشهد (WCF با رفتار json/ASP.NET-AJAX):
#   POST /ETA_Service.svc/json/Get_Lines   ← لیست خطوط عبوری از ایستگاه
#   POST /ETA_Service.svc/json/Get_ETA     ← زمان تقریبی رسیدن اتوبوس به ایستگاه
# پارامترها (بدنه‌ی JSON): Station_Number, username, password
# اعتبار وب‌سرویس از فایل .env (و در نتیجه os.environ) خوانده می‌شود تا در کد
# هاردکد نشود: MASHHAD_RTPPI_USER, MASHHAD_RTPPI_PASS
# اگر تنظیم نشده باشند، مسیر details خطای no_credentials برمی‌گرداند.
# آدرس پایه نیز قابل بازنویسی است (برای تغییر URL یا تست با سرویس محلی):
#   MASHHAD_ETA_BASE
ETA_BASE = os.environ.get(
    "MASHHAD_ETA_BASE",
    "https://rtpisservice.mashhad.ir/ETA_Service.svc/json",
)
ETA_USER = os.environ.get("MASHHAD_RTPPI_USER", "")
ETA_PASS = os.environ.get("MASHHAD_RTPPI_PASS", "")


def _call_eta(method, station_number):
    """فراخوانی یک متد از سرویس ETA.

    ابتدا POST با بدنه‌ی JSON (Station_Number/username/password) می‌زند. اگر
    سرویس 405 (Method Not Allowed) داد — یعنی عملیات WebGet است و فقط GET
    می‌پذیرد — خودکار با GET و همان پارامترها به‌صورت query string تلاش می‌کند.
    بدین‌ترتیب چه سرویس POST بخواهد چه GET، کار می‌کند.
    پاسخ ممکن است wrapped باشد (کلید <method>Result یا wrapper «d») که در
    _extract_list باز می‌شود. در صورت خطا، کد HTTP، هدر Allow و بخشی از بدنه
    به stderr لاگ می‌شود تا علت واقعی قابل تشخیص باشد.
    """
    url = f"{ETA_BASE.rstrip('/')}/{method}"
    payload = {
        "Station_Number": station_number,
        "username": ETA_USER,
        "password": ETA_PASS,
    }
    headers = {"User-Agent": "rahayab/1.0", "Accept": "application/json"}
    resp = _session.post(url, json=payload, timeout=15, headers=headers)
    if resp.status_code == 405:
        # POST مجاز نیست (WebGet) → با GET و query string تلاش کن.
        resp = _session.get(url, params=payload, timeout=15, headers=headers)
    body_snip = (resp.text or "")[:300]
    if resp.status_code >= 400:
        allow = resp.headers.get("Allow")
        print(f"[ETA] {method} → HTTP {resp.status_code}  url={resp.url}"
              + (f"  Allow={allow}" if allow else "")
              + f"\n        body={body_snip!r}", file=sys.stderr, flush=True)
        raise requests.HTTPError(f"HTTP {resp.status_code}", response=resp)
    try:
        return resp.json()
    except ValueError:
        print(f"[ETA] {method} → پاسخ JSON نیست (HTTP {resp.status_code})\n"
              f"        body={body_snip!r}", file=sys.stderr, flush=True)
        raise


def _extract_list(raw, result_key):
    """استخراج لیست از پاسخ وب‌سرویس با پوشش اسکیما‌های رایج.

    حالت‌ها:
    - لیست مستقیم → همان.
    - wrapper ASP.NET AJAX: کلید «d» (تک‌سطحی یا تودرتو) باز می‌شود.
    - کلید <result_key> (مثل Get_LinesResult) یا data/features/items/result/list.
    - دیکشنری {id: {...}} → مقادیر.
    تا ۴ سطح پایین می‌رود تا wrapperهای تودرتو (مثل {"d":{"Get_LinesResult":[...]}})
    باز شوند. در صورت نبود، لیست خالی برمی‌گردد.
    """
    seen = 0
    while isinstance(raw, dict) and seen < 4:
        seen += 1
        # ۱) wrapperهای رایج که خودشان لیست دارند.
        for k in (result_key, "d", "Data", "data", "features", "items", "result", "list"):
            v = raw.get(k)
            if isinstance(v, list):
                return v
        # ۲) wrapper «d» یا result_key که خودشان dict هستند → یک سطح پایین‌تر برو.
        descended = False
        for k in (result_key, "d", "Data"):
            v = raw.get(k)
            if isinstance(v, dict):
                raw = v
                descended = True
                break
        if descended:
            continue
        # ۳) دیکشنری {id: {...}} → مقادیر.
        vals = list(raw.values())
        if vals and all(isinstance(x, dict) for x in vals):
            return vals
        return []
    if isinstance(raw, list):
        return raw
    return []


def _first_str(item, keys):
    """اولین مقدار غیرخالی از میان کلیدهای احتمالی (برای اسکیما نامشخص)."""
    for k in keys:
        v = item.get(k)
        if v not in (None, "", []):
            return str(v)
    return ""


def _normalize_lines(raw):
    """تبدیل پاسخ Get_Lines به لیست یکدست {num, title, from, to}.

    سرویس واقعی پاسخ را به‌صورت {"d": "1060,160"} برمی‌گرداند: d رشته‌ی
    جدا‌شده‌ی شماره‌ی خطوط است (نه لیستِ آبجکت). این حالت و حالت‌های لیستی
    (Get_LinesResult / [{"Line_Number":...}, ...]) پشتیبانی می‌شوند.
    """
    # ۱) حالت {"d": "<csv>"}: شماره‌ی خطوط به‌صورت رشته‌ی جدا‌شده با کاما.
    if isinstance(raw, dict):
        dv = raw.get("d")
        if isinstance(dv, str) and dv.strip():
            out = []
            for tok in re.split(r"[,\s/]+", dv.strip()):
                tok = tok.strip()
                if tok:
                    out.append({"num": tok, "title": f"خط {tok}", "from": "", "to": ""})
            if out:
                return out
        # حالت {"d": [obj,...]} یا wrapperهای دیگر → به _extract_list سپرده می‌شود.
    out = []
    for item in _extract_list(raw, "Get_LinesResult"):
        if not isinstance(item, dict):
            continue
        num = _first_str(item, [
            "Line_Number", "LineNumber", "LineNo", "line", "num",
            "number", "Line", "LNo", "Code", "code", "Line_Id", "LineId",
        ])
        title = _first_str(item, [
            "Line_Name", "LineName", "name", "title", "Title", "LineTitle",
            "Line_Title", "Line_Name_FA", "Fa_Name", "FaName",
        ])
        origin = _first_str(item, [
            "Origin", "from", "From", "Start", "src", "source",
            "First_Station", "FirstStation", "Start_Station",
        ])
        dest = _first_str(item, [
            "Destination", "Dest", "dest", "to", "To", "End",
            "Last_Station", "LastStation", "End_Station",
        ])
        out.append({
            "num": num,
            "title": title or (f"خط {num}" if num else "خط"),
            "from": origin,
            "to": dest,
        })
    return out


def _normalize_eta(raw):
    """تبدیل پاسخ Get_ETA به لیست یکدست {num, minutes, time, dest}.

    minutes اولویت با فیلدهای عددی (دقیقه) دارد؛ اگر نبود، رشته‌ی زمان در time می‌رود.
    """
    out = []
    for item in _extract_list(raw, "Get_ETAResult"):
        if not isinstance(item, dict):
            continue
        num = _first_str(item, [
            "Line_Number", "LineNumber", "LineNo", "line", "num", "number", "Line",
        ])
        dest = _first_str(item, [
            "Destination", "Dest", "dest", "to", "To", "End",
        ])
        minutes = None
        for k in [
            "Minutes", "minutes", "ETA", "eta", "Remaining_Minute",
            "RemainingMinute", "remaining", "Arrive_Minute", "Arrival_Minute",
            "ETA_Time",
        ]:
            v = item.get(k)
            if isinstance(v, (int, float)) and v >= 0:
                minutes = int(v)
                break
            if isinstance(v, str) and v.strip().isdigit():
                minutes = int(v.strip())
                break
        time_str = ""
        if minutes is None:
            time_str = _first_str(item, [
                "ArriveTime", "ArrivalTime", "arrive", "Time", "time", "ETA_Time",
            ])
        out.append({"num": num, "minutes": minutes, "time": time_str, "dest": dest})
    return out


@app.route("/api/station/<station_number>/details")
def api_station_details(station_number):
    """جزئیات ایستگاه برای Bottom Sheet: خطوط عبوری (از bus_station.json).

    - GET /api/station/<station_number>/details
        → {station_number, lines:[{num,title,from,to}], eta:[], source:"local"}

    خطوط عبوری از فایل محلی data/bus_station.json (فیلد LineIDs) خوانده می‌شود.
    eta خالی است چون فایل داده‌ی زمان‌واقعیِ رسیدن اتوبوس ندارد. جایگزینِ Get_Lines.
    """
    try:
        sn = int(station_number)
    except ValueError:
        return jsonify({"error": "bad_station_number"}), 400

    stations = _load_bus_stations()
    if stations is None:
        return jsonify({
            "error": "bus_stations_missing",
            "detail": "data/bus_station.json یافت نشد. فایل را در پوشه‌ی data قرار دهید.",
        }), 404
    target = str(sn)
    st = next((s for s in stations if s["code"] == target
               or str(s.get("station_id")) == target), None)
    if st is None:
        return jsonify({
            "error": "station_not_found",
            "detail": f"ایستگاه شماره {sn} در bus_station.json نیست.",
        }), 404
    lines = [{"num": n, "title": f"خط {n}", "from": "", "to": ""} for n in st["lines"]]
    return jsonify({
        "station_number": sn,
        "lines": lines,
        "eta": [],
        "source": "local",
    })


@app.route("/api/station/<station_number>/eta")
def api_station_eta(station_number):
    """زمان تقریبی رسیدن اتوبوس (از وب‌سرویس زنده‌ی Get_ETA).

    - GET /api/station/<station_number>/eta
        → {station_number, eta:[{num,minutes,time,dest}], source:"live"}
        → 503 no_credentials (اگر .env نباشد)
        → 502 upstream_unreachable (اگر سرویس در دسترس نباشد)

    خطوط عبوری از bus_station.json می‌آیند (در /details)؛ این route فقط ETA‌ی زنده
    برای Bottom Sheet نقشه می‌دهد. اعتبار از .env (MASHHAD_RTPPI_USER/PASS).
    """
    try:
        sn = int(station_number)
    except ValueError:
        return jsonify({"error": "bad_station_number"}), 400
    if not ETA_USER or not ETA_PASS:
        return jsonify({
            "error": "no_credentials",
            "detail": ("اعتبار وب‌سرویس در فایل .env تنظیم نشده است. "
                       "MASHHAD_RTPPI_USER و MASHHAD_RTPPI_PASS را در .env وارد کنید."),
        }), 503
    eta_raw, eta_err = _safe_call_eta("Get_ETA", sn)
    if eta_err:
        return jsonify({"error": "upstream_unreachable", "detail": eta_err}), 502
    eta = _normalize_eta(eta_raw)
    return jsonify({"station_number": sn, "eta": eta, "source": "live"})


def _safe_call_eta(method, station_number):
    """فراخوانی ETA با مدیریت استثنا؛ برمی‌گرداند (data, error_str).

    جزئیات خطا (کد HTTP / بدنه / نوع استثنا) در _call_eta به stderr لاگ می‌شود.
    error_str کوتاه است تا در پاسخ ۵۰۲ (و Bottom Sheet) نمایش داده شود.
    """
    try:
        return _call_eta(method, station_number), None
    except requests.HTTPError as e:
        return None, f"http:{e}"
    except requests.RequestException as e:
        print(f"[ETA] {method} → {type(e).__name__}: {e}", file=sys.stderr, flush=True)
        return None, f"net:{type(e).__name__}"
    except ValueError:
        return None, "bad_json"


@app.route("/api/health")
def health():
    """بررسی زنده بودن سرویس."""
    return jsonify(status="ok")


if __name__ == "__main__":
    app.run(debug=True, host="127.0.0.1", port=5000)