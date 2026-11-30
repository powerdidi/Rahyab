"""داده‌های شبکه‌ی حمل‌ونقل مشهد — بارگذاری از فایل‌های JSON.

ایستگاه‌ها و خطوط از data/network.json خوانده می‌شوند (نقاط/خطوط واقعی مشهد
با مختصات lat/lng). قیمت‌گذاری اتوبوس/BRT از data/price_line_bus.json
(بر اساس شماره‌ی خط + ساعت). هیچ دیتای hardcode‌شده‌ای در کد نیست — همه‌چیز از JSON.

اگر داده‌ی واقعیِ وب‌سرویس در دسترس قرار گرفت، کافی است data/network.json
با خروجی وب‌سرویس جایگزین شود؛ این ماژول بدون تغییر کار می‌کند.
"""
import json
import os

_DIR = os.path.dirname(os.path.abspath(__file__))
NETWORK_FILE = os.path.join(_DIR, "data", "network.json")
PRICE_FILE = os.path.join(_DIR, "data", "price_line_bus.json")


def _load_json(path, default):
    """خواندن امن یک فایل JSON با fallback در صورت نبود/خرابی."""
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return default


_net = _load_json(NETWORK_FILE, {"stations": {}, "lines": {}})
STATIONS = _net.get("stations", {})
LINES = _net.get("lines", {})


def network_json():
    """خروجی JSON شبکه برای ارسال به کلاینت (/api/network و RA_DATA در /plan)."""
    return {"stations": STATIONS, "lines": LINES}


_LINE_PRICES_CACHE = None


def load_line_prices():
    """خواندن data/price_line_bus.json → {line_num(str): [{startTime, amount}, ...]}.

    مقدار برگشتی مستقیماً به کلاینت تزریق می‌شود (RA_DATA.prices در صفحه‌ی /plan).
    کلیدها شماره‌ی خط (str) هستند؛ قیمت بر اساس ساعت با شروع از آخرین startTime <= اکنون
    در combined.js انتخاب می‌شود. مترو در این فایل نیست (۳٬۰۰۰ تومان ثابت در کد).
    """
    global _LINE_PRICES_CACHE
    if _LINE_PRICES_CACHE is not None:
        return _LINE_PRICES_CACHE
    out = {}
    for e in _load_json(PRICE_FILE, []):
        out[str(e["line"])] = e.get("prices", [])
    _LINE_PRICES_CACHE = out
    return out