/* ================= ابزارها ================= */
const $ = s => document.querySelector(s);
const FA = '۰۱۲۳۴۵۶۷۸۹';
const fa = v => String(v).replace(/\d/g, d => FA[d]);
const faMoney = n => fa(Math.round(n).toLocaleString('en-US')).replace(/,/g, '٬');
const faTime = m => {
  m = Math.round(((m % 1440) + 1440) % 1440);
  return fa(String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'));
};
const icons = () => { if (window.lucide) lucide.createIcons(); };

/* داده‌های تزریق‌شده از سمت سرور (در گام‌های بعد از وب‌سرویس) */
const DATA = window.RA_DATA || {};
const NOTICES = DATA.notices || [];

/* ================= toast ================= */
let toastT = null;
function toast(msg, icon = 'check') {
  const h = $('#toastHost');
  if (!h) return;
  h.innerHTML = `<div class="toast"><i data-lucide="${icon}"></i><span>${msg}</span></div>`;
  icons();
  clearTimeout(toastT);
  toastT = setTimeout(() => { h.innerHTML = ''; }, 2600);
}

/* ================= sheet (پایین‌صفحه‌ای) ================= */
function openSheet(html) {
  const host = $('#sheetHost');
  if (!host) return;
  host.innerHTML = `<div class="sh-back"></div><div class="sheet">${html}</div>`;
  host.classList.add('on');
  requestAnimationFrame(() => host.classList.add('in'));
  icons();
  const back = host.querySelector('.sh-back');
  if (back) back.onclick = closeSheet;
}
function closeSheet() {
  const host = $('#sheetHost');
  if (!host || !host.classList.contains('on')) return;
  host.classList.remove('in');
  setTimeout(() => { host.classList.remove('on'); host.innerHTML = ''; }, 280);
}

/* ================= نوار اعلان‌ها (ticker) ================= */
let tkI = null, tkIdx = 0;
function startTicker() {
  stopTicker();
  if (NOTICES.length < 2) return;
  tkI = setInterval(() => {
    tkIdx = (tkIdx + 1) % NOTICES.length;
    const el = $('#tick');
    if (!el) return;
    el.classList.remove('tk-anim');
    void el.offsetWidth;
    el.textContent = NOTICES[tkIdx];
    el.classList.add('tk-anim');
  }, 4200);
}
function stopTicker() {
  clearInterval(tkI);
  tkI = null;
}

/* ================= dock ================= */
function setDock(p) {
  document.querySelectorAll('#dock button').forEach(b => {
    b.classList.toggle('on', b.dataset.dock === p);
  });
}

/* ================= ناوبری =================
   صفحات ساخته‌شده به مسیر واقعی Flask هدایت می‌شوند؛
   بقیه فعلاً پیام «در گام‌های بعد» می‌دهند. */
const ROUTES = {
  home: '/',
  map: '/map',
  bus: '/bus',
};
const COMING_SOON = {
  combo: 'مسیریاب ترکیبی',
  qr: 'اسکن ایستگاه',
};
function go(page) {
  if (ROUTES[page]) { window.location.href = ROUTES[page]; return; }
  const label = COMING_SOON[page];
  if (label) toast('این بخش در گام‌های بعد ساخته می‌شود', 'info');
}

/* رویدادهای سراسری */
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]');
  if (g) { go(g.dataset.go); return; }
  const m = e.target.closest('[data-m]');
  if (m && m.dataset.m === 'map') { go('map'); return; }
  const s = e.target.closest('[data-soon]');
  if (s) { toast('این بخش به‌زودی فعال می‌شود', 'info'); return; }
});
document.querySelectorAll('#dock button').forEach(b => {
  b.onclick = () => go(b.dataset.dock);
});

/* ================= ساعت و تاریخ ================= */
function clockTick() {
  const d = new Date();
  const cEl = $('#clock');
  if (cEl) cEl.textContent = fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  const dEl = $('#date');
  if (dEl) {
    try {
      dEl.textContent = new Intl.DateTimeFormat('fa-IR', { day: 'numeric', month: 'long' }).format(d);
    } catch (e) {
      dEl.textContent = '';
    }
  }
}

/* ================= خانه: جستجوی ایستگاه + انتخاب از نقشه ================= */
const LOC_TILE = "https://basemap.mashhad.ir/geoserver/gwc/service/tms/1.0.0/MashhadBaseMap1401@EPSG:900913@png/{z}/{x}/{y}.png";
const LOC_CENTER = [36.329616, 59.56543];
let STATIONS = null;
const H = { from: null, to: null };
let searchTimer = null;
let locMap = null, locLayer = null, locMarker = null, locChosen = null, locKey = null, locPickId = 0;

async function loadStations() {
  if (STATIONS) return STATIONS;
  try {
    const r = await fetch('/api/stations');
    const d = await r.json();
    STATIONS = (d && d.stations) ? d.stations : [];
  } catch (e) { STATIONS = []; }
  return STATIONS;
}
function homeReady() { return !!(H.from && H.to); }
function syncHomeCta() { const b = $('#hPlan'); if (b) b.disabled = !homeReady(); }
function stName(code) { const s = (STATIONS || []).find(x => String(x.code) === String(code)); return s ? s.name : code; }
// برچسب مبدا/مقصد در ورودی خانه: برای نقطه‌ی انتخاب‌شده روی نقشه فقط نام خیابان
// (اگر هنوز از سرویس آدرس نیامده، مختصات به‌عنوان جایگزین موقت)؛ برای جستجو، نام ایستگاه.
function locLabel(v) {
  if (v && typeof v === 'object') return v.name || `موقعیت (${fa(v.lat)}, ${fa(v.lng)})`;
  return stName(v);
}
// تبدیل مقدار مبدا/مقصد به [lat,lng] برای ارسال به صفحه‌ی مسیریابی ترکیبی
function pointOf(v) {
  if (v && typeof v === 'object') return [v.lat, v.lng];
  const s = (STATIONS || []).find(x => String(x.code) === String(v));
  return s ? [s.lat, s.lng] : null;
}
function markField(inp) {
  const box = inp.closest('.pf'); if (!box) return;
  const set = !!H[inp.dataset.key];
  box.classList.toggle('pf-set', set);
  box.classList.toggle('ph', !set);
}
function renderHomeList(q, key) {
  const list = $('#hList'); if (!list) return;
  const ql = q.trim().toLowerCase();
  if (!ql) { list.innerHTML = ''; return; }
  const ms = (STATIONS || []).filter(s =>
    s.name.toLowerCase().includes(ql) || String(s.code).includes(ql)
  ).slice(0, 8);
  if (!ms.length) {
    list.innerHTML = `<div class="pk-list-inline"><div class="sres-row" style="justify-content:center;color:var(--mut)">ایستگاهی یافت نشد</div></div>`;
    icons(); return;
  }
  list.innerHTML = `<div class="pk-list-inline"><div class="sres">${ms.map(s =>
    `<button class="sres-row" data-sid="${s.code}" type="button"><i data-lucide="map-pin"></i><span class="sres-tx"><b>${s.name}</b><span>کد: ${fa(s.code)}</span></span></button>`
  ).join('')}</div></div>`;
  icons();
  list.querySelectorAll('[data-sid]').forEach(el => el.onclick = () => {
    H[key] = el.dataset.sid;
    const inp = $(key === 'from' ? '#hFrom' : '#hTo');
    if (inp) { inp.value = stName(el.dataset.sid); markField(inp); }
    list.innerHTML = '';
    syncHomeCta();
    toast(`${key === 'from' ? 'مبدا' : 'مقصد'} ثبت شد`, 'check');
  });
}
function onHomeInput(inp) {
  const key = inp.dataset.key;
  if (H[key]) { H[key] = null; markField(inp); syncHomeCta(); }
  clearTimeout(searchTimer);
  const q = inp.value.trim();
  if (q.length < 2) { if ($('#hList')) $('#hList').innerHTML = ''; return; }
  // جستجو با تأخیر ۵۰۰ms (کمتر از ۲ ثانیه) پس از تایپ کاراکتر دوم
  searchTimer = setTimeout(async () => {
    await loadStations();
    renderHomeList(inp.value, key);
  }, 500);
}
function destroyLocMap() {
  if (locMap) { try { locMap.remove(); } catch (e) {} locMap = null; locLayer = null; locMarker = null; locChosen = null; }
}
function locPinIcon() {
  return L.divIcon({
    className: 'loc-pin',
    html: '<span class="loc-pin-dot"></span>',
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}
function showLocMarker(latlng) {
  if (locMarker) locMarker.setLatLng(latlng);
  else if (window.L && locMap) locMarker = L.marker(latlng, { icon: locPinIcon() }).addTo(locMap);
}
// بازگردانی نام خیابان از مختصات (پروکسی /api/reverse → Nominatim، فارسی).
// نام خیابان (road) یا نزدیک‌ترین نام مکانی را برمی‌گرداند؛ در صورت خطا null.
function reverseGeocode(lat, lng) {
  return fetch(`/api/reverse?lat=${lat}&lng=${lng}`)
    .then(r => r.ok ? r.json() : null)
    .then(d => (d && d.name) || null)
    .catch(() => null);
}
function pickLocPoint(key, latlng) {
  // نقشه خالی است — کاربر نقطه‌ی واقعی (lat/lng) را انتخاب می‌کند، نه ایستگاه.
  // نام خیابان به‌صورت ناهمگام از سرویس آدرس گرفته می‌شود و روی دکمه‌ی تأیید ظاهر می‌شود.
  const id = ++locPickId;
  locChosen = { lat: +latlng[0].toFixed(5), lng: +latlng[1].toFixed(5), name: null, nameP: null };
  locKey = key;
  showLocMarker(latlng);
  const conf = $('#locConfirm');
  if (conf) {
    conf.disabled = false;
    const sp = conf.querySelector('span'); if (sp) sp.textContent = `تأیید موقعیت (${fa(locChosen.lat)}، ${fa(locChosen.lng)})`;
  }
  locChosen.nameP = reverseGeocode(locChosen.lat, locChosen.lng);
  locChosen.nameP.then(name => {
    if (id !== locPickId || !locChosen) return; // انتخاب عوض شده یا شیت بسته شده
    if (name) {
      locChosen.name = name;
      const c = $('#locConfirm'); if (c) { const sp = c.querySelector('span'); if (sp) sp.textContent = `تأیید: ${name}`; }
    }
  });
}
function openLocSheet(key) {
  destroyLocMap();
  openSheet(`<div class="sh-h"></div>
    <h3 class="sh-t">${key === 'from' ? 'انتخاب مبدا' : 'انتخاب مقصد'} روی نقشه</h3>
    <div id="locMap" class="loc-map"></div>
    <div class="loc-actions">
      <button class="ghost" id="locMe" type="button"><i data-lucide="locate-fixed"></i>موقعیت من</button>
      <button class="ghost" id="locConfirm" type="button" disabled><i data-lucide="check"></i><span>تأیید</span></button>
    </div>
    <p class="loc-hint">روی هر نقطه از نقشه ضربه بزنید تا موقعیت ${key === 'from' ? 'مبدا' : 'مقصد'} شما ثبت شود. نزدیک‌ترین ایستگاه (مترو/اتوبوس) هنگام مسیریابی پیدا می‌شود.</p>`);
  icons();
  initLocMap(key);
}
function initLocMap(key) {
  if (!window.L) { toast('نقشه بارگذاری نشد', 'info'); return; }
  locMap = L.map('locMap', { zoomControl: false, attributionControl: true }).setView(LOC_CENTER, 13);
  // لایه‌ی پایه‌ی همیشه‌در دسترس (OSM) — زیرین؛ اگر نقشه‌ی پایه‌ی مشهد در دسترس نبود،
  // جای خالی آن را پر می‌کند تا نقشه هرگز خالی نماند.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    minZoom: 7, maxZoom: 19, attribution: '© OpenStreetMap',
  }).addTo(locMap);
  // نقشه‌ی پایه‌ی رسمی مشهد — روی OSM؛ وقتی در دسترس باشد، آن را می‌پوشاند.
  L.tileLayer(LOC_TILE, { minZoom: 7, maxZoom: 20, tms: true, attribution: 'Mashhad Map' }).addTo(locMap);
  // نقشه خالی — بدون نشانگر ایستگاه‌ها؛ کاربر نقطه‌ی دلخواه را روی نقشه انتخاب می‌کند.
  locMap.on('click', e => pickLocPoint(key, [e.latlng.lat, e.latlng.lng]));
  const me = $('#locMe');
  if (me) me.onclick = () => {
    if (!navigator.geolocation) { toast('موقعیت‌یاب در دسترس نیست', 'info'); return; }
    me.disabled = true;
    navigator.geolocation.getCurrentPosition(pos => {
      me.disabled = false;
      const p = [pos.coords.latitude, pos.coords.longitude];
      showLocMarker(p);
      locMap.setView(p, 15);
      toast('موقعیت شما روی نقشه', 'locate-fixed');
    }, () => { me.disabled = false; toast('دسترسی به موقعیت ممکن نشد', 'info'); }, { enableHighAccuracy: true, timeout: 8000 });
  };
  const conf = $('#locConfirm');
  if (conf) conf.onclick = () => {
    if (!locChosen) return;
    const pt = locChosen, k = locKey, nameP = pt.nameP;
    H[k] = { lat: pt.lat, lng: pt.lng, name: pt.name || null }; // موقعیت انتخاب‌شده روی نقشه
    const inp = $(k === 'from' ? '#hFrom' : '#hTo');
    if (inp) { inp.value = locLabel(H[k]); markField(inp); }
    syncHomeCta();
    // اگر نام خیابان هنوز از سرویس نیامده، وقتی آمد ورودی را به‌روز کن (فقط نام خیابان).
    if (!H[k].name && nameP) {
      nameP.then(name => {
        if (name && H[k] && H[k].lat === pt.lat) {
          H[k].name = name;
          const i = $(k === 'from' ? '#hFrom' : '#hTo'); if (i) { i.value = name; markField(i); }
        }
      });
    }
    destroyLocMap();
    closeSheet();
    toast(`${k === 'from' ? 'مبدا' : 'مقصد'} ثبت شد`, 'map-pin');
  };
  // بستن با بک‌دراپ هم نقشه را از بین می‌برد (جلوگیری از نشت leaflet)
  const back = $('#sheetHost') && $('#sheetHost').querySelector('.sh-back');
  if (back) back.onclick = () => { destroyLocMap(); closeSheet(); };
  setTimeout(() => { if (locMap) locMap.invalidateSize(); }, 400);
}
function bindHome() {
  document.querySelectorAll('.pick .pf-input').forEach(inp => {
    inp.oninput = () => onHomeInput(inp);
    inp.onfocus = () => { if (inp.value.trim().length >= 2) onHomeInput(inp); };
  });
  document.querySelectorAll('.pick .loc-tg').forEach(btn => {
    btn.onclick = () => openLocSheet(btn.dataset.loc);
  });
  const plan = $('#hPlan');
  if (plan) plan.onclick = () => {
    if (!homeReady()) return;
    const a = pointOf(H.from), b = pointOf(H.to);
    if (!a || !b) { toast('موقعیت مبدا یا مقصد نامشخص است', 'info'); return; }
    // صفحه‌ی مسیریابی ترکیبی: نزدیک‌ترین ایستگاه مترو/اتوبوس + مسیر چندوجهی (سوار/پیاده/انتقال)
    location.href = `/plan?from=${a[0]},${a[1]}&to=${b[0]},${b[1]}`;
  };
  syncHomeCta();
  loadStations(); // پیش‌بارگذاری برای جستجوی سریع
}

/* ================= شروع — فقط در صفحه خانه ================= */
icons();
if (DATA.page === 'home') {
  setDock('home');
  clockTick();
  setInterval(clockTick, 1000);
  startTicker();
  bindHome();
}