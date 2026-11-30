/* ================= صفحه‌ی مسیریاب اتوبوس (هم‌ساخت با پروتوتایپ) =================
   ویزارد ۴ مرحله‌ای: مبدا → خط → مقصد → مسیر.
   داده‌ها: لیست ایستگاه‌ها از /api/stations (کش محلی)؛ خطوط عبوری از
   /api/station/<code>/details. در لود اولیه لیستی نمایش داده نمی‌شود؛
   جستجو با حداقل ۳ کاراکتر و دیبِاونس ۲ ثانیه‌ای اجرا می‌شود.
   مرحله‌ی ۳ (مقصد): ایستگاه‌های خط انتخاب‌شده از /api/bus-line/<num>/stations
   (محلی، از data/mashhad_stations_lines.json). مرحله‌ی ۴: خلاصه‌ی مسیر.
*/
(function () {
  if (!window.RA_DATA || window.RA_DATA.page !== "bus") return;

  const $ = (s) => document.querySelector(s);
  const FA = "۰۱۲۳۴۵۶۷۸۹";
  const fa = (v) => String(v).replace(/\d/g, (d) => FA[d]);
  const icons = () => { if (window.lucide) lucide.createIcons(); };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // نرمال‌سازی ارقام فارسی/عربی → لاتین و ی/ک عربی → فارسی برای جستجوی resilient.
  const FA_D = "۰۱۲۳۴۵۶۷۸۹", AR_D = "٠١٢٣٤٥٦٧٨٩";
  const unfa = (v) => String(v == null ? "" : v).replace(/[۰-۹٠-٩]/g, (d) => {
    let i = FA_D.indexOf(d); if (i < 0) i = AR_D.indexOf(d);
    return i >= 0 ? String(i) : d;
  });
  const norm = (s) => unfa(s).replace(/ي/g, "ی").replace(/ك/g, "ک").toLowerCase().trim();

  const LINE_COLOR = "#5BAB49";            // سبز اتوبوس، مطابق پروتوتایپ
  const STEPS = ["مبدا", "خط", "مقصد", "مسیر"];
  const SEARCH_DEBOUNCE_MS = 2000;         // مکس ۲ ثانیه
  const MIN_QUERY = 3;                     // بعد از کاراکتر سوم
  const RESULT_CAP = 80;

  // state
  const S = { step: 1, origin: null, lines: null, loc: false, line: null, lineStations: null, dest: null };
  let STATIONS = [];
  let searchTimer = null;

  document.addEventListener("DOMContentLoaded", init);

  async function init() {
    if (window.setDock) setDock("bus");
    await loadStations();   // پیش‌بارگذاری لیست محلی (بدون رندر هیچ لیستی)
    render();
  }

  /* ---- رندر کل صفحه (همانند renderBus پروتوتایپ) ---- */
  function render() {
    const sub = S.step === 1
      ? "مبدا را از محدوده خود یا با جستجو انتخاب کنید"
      : S.step === 2 ? "خط عبوری را انتخاب کنید"
      : S.step === 3 ? "ایستگاه مقصد را از خط انتخاب کنید"
      : "مسیر انتخاب‌شده";
    const head = pageHead("مسیریاب اتوبوس", sub);
    const stepper = renderStepper();
    const body = S.step === 1 ? step1() : S.step === 2 ? step2() : S.step === 3 ? step3() : step4();
    $("#screen").innerHTML = `<div class="page">${head}${stepper}${body}</div>`;
    icons();
    wire();
  }

  function pageHead(title, sub) {
    return `<header class="p-head"><button class="icon-btn" id="backBtn" type="button"><i data-lucide="arrow-right"></i></button>
      <div class="ph-tx"><h1>${esc(title)}</h1><p>${esc(sub)}</p></div></header>`;
  }

  function renderStepper() {
    return `<div class="stepper step-${S.step}">${STEPS.map((t, i) => {
      const n = i + 1;
      const st = n < S.step ? "done" : n === S.step ? "cur" : "";
      const inner = n < S.step ? '<i data-lucide="check"></i>' : fa(n);
      return `<button class="stp ${st}" data-st="${n}" ${n < S.step ? "" : "disabled"} type="button">
        <span class="stn">${inner}</span><span class="stl">${t}</span></button>`;
    }).join("")}</div>`;
  }

  /* ---- مرحله ۱: جستجوی ایستگاه مبدا ---- */
  function step1() {
    const obar = S.origin ? originBar(S.origin, "ایستگاه مبدا") : "";
    return `${obar}
      <div class="srch">
        <i data-lucide="search"></i>
        <input id="stIn" placeholder="نام ایستگاه، کد یا شماره خط…">
        <button class="qr-tg" id="qrScanBtn" type="button" title="اسکن QR ایستگاه"><i data-lucide="scan-line"></i></button>
        <button class="loc-tg ${S.loc ? "on" : ""}" id="locTg" type="button" title="موقعیت مکانی دستگاه"><i data-lucide="${S.loc ? "locate-fixed" : "map-pin-off"}"></i></button>
      </div>
      <div id="stRes"></div>`;
  }

  function originBar(o, label) {
    return `<div class="obar"><span class="oic"><i data-lucide="map-pin"></i></span>
      <span class="otx"><span>${esc(label)}</span><b>${esc(o.name)}</b></span>
      <button class="chg" data-act="chgOrigin" type="button">تغییر</button></div>`;
  }

  // نوار خط انتخابی (مثل پروتوتایپ): چیپِ خط + برچسب «خط انتخابی» + نام خط + دکمه‌ی «تغییر».
  // در مرحله‌ی ۳ و ۴ نشان داده می‌شود تا کاربر بتواند خط را عوض کند (→ بازگشت به مرحله‌ی ۲).
  function lineObar(ln) {
    const title = ln.title || ("خط " + (ln.num || ""));
    return `<div class="obar"><span class="lchip lg" style="--c:${LINE_COLOR}">${fa(ln.num || "—")}</span>
      <span class="otx"><span>خط انتخابی</span><b>اتوبوس ${esc(title)}</b></span>
      <button class="chg" data-act="chgLine" type="button">تغییر</button></div>`;
  }

  /* ---- مرحله ۲: خطوط عبوری ایستگاه انتخاب‌شده ---- */
  function step2() {
    let body;
    if (S.lines == null) body = `<div class="load-tx">در حال دریافت خطوط عبوری...</div>`;
    else if (!S.lines.length) body = `<div class="load-tx">خط عبوری ثبت نشده است.</div>`;
    else body = S.lines.map(lineCard).join("");
    return `${originBar(S.origin, "ایستگاه مبدا")}
      <p class="lbl">خطوطی که از این ایستگاه عبور می‌کنند — یکی را انتخاب کن:</p>
      ${body}`;
  }

  function lineCard(ln) {
    const sub = ln.to ? `به سمت ${esc(ln.to)}` : (ln.from ? `از ${esc(ln.from)}` : "خط اتوبوس");
    const title = ln.title || (`خط ${ln.num || ""}`);
    return `<button class="line-card" data-line="${esc(ln.num)}" type="button">
      <span class="lchip lg" style="--c:${LINE_COLOR}">${fa(ln.num || "—")}</span>
      <span class="lc-tx"><b>${esc(title)}</b><span>${sub}</span></span>
      <i data-lucide="chevron-left"></i></button>`;
  }

  /* ---- مرحله ۳: ایستگاه‌های خط انتخاب‌شده (انتخاب مقصد) ---- */
  function step3() {
    const ln = S.line || {};
    let body;
    if (S.lineStations == null) body = `<div class="load-tx">در حال دریافت ایستگاه‌های خط…</div>`;
    else if (!S.lineStations.length) body = `<div class="load-tx">ایستگاهی برای این خط ثبت نشده است.</div>`;
    else body = `<div class="sres">${S.lineStations.map(destRow).join("")}</div>`;
    return `${originBar(S.origin, "ایستگاه مبدا")}
      ${lineObar(ln)}
      <p class="lbl">ایستگاه‌های خط — مقصد را انتخاب کنید:</p>
      ${body}`;
  }

  function destRow(st) {
    return `<button class="sres-row" type="button" data-code="${esc(st.code)}">
        <i data-lucide="map-pin"></i>
        <span class="sres-tx"><b>${esc(st.name || "بدون نام")} <span>(کد ${fa(st.code)})</span></b><span>ایستگاه اتوبوس</span></span>
        <i data-lucide="chevron-left"></i></button>`;
  }

  /* ---- مرحله ۴: خلاصه‌ی مسیر (مبدا/خط/مقصد) ---- */
  /* ---- ترسیم شماتیک مسیر (port از پروتوتایپ) ----
     مسیرِ ایستگاه‌های بین مبدا و مقصد را به‌صورت یک SVG عمودی می‌کشد: خطِ پس‌زمینه‌ی
     خاکستری، خطِ رنگیِ حرکت (با انیمیشنِ رسم از طریق pathLength=1)، خط‌چینِ سفید،
     گره‌های ایستگاه (مبدا = دایره‌ی توپر، مقصد = حلقه‌ی چرخان، میانی = حلقه‌ی کوچک)،
     برچسب نام + کد، چیپ‌های «مبدا»/«مقصد»، و نشانِ اتوبوس که با animateMotion روی
     مسیر حرکت می‌کند. بدون تیکرِ JS — همگی CSS/SMIL. */
  function catmull(pts) {
    let d = `M ${pts[0][0]} ${pts[0][1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
      d += ` C ${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)} ${(p1[1] + (p2[1] - p0[1]) / 6).toFixed(1)}, ${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(1)} ${(p2[1] - (p3[1] - p1[1]) / 6).toFixed(1)}, ${p2[0]} ${p2[1]}`;
    }
    return d;
  }
  function routeSVG(seg, col) {
    const n = seg.length;
    if (n < 2) return "";
    const xs = [66, 262, 112, 240, 74, 252, 96, 268, 62, 236];
    const pts = seg.map((s, i) => [i === 0 ? 70 : i === n - 1 ? 258 : xs[i % xs.length], 92 + i * 88]);
    const W = 340, H = 92 + (n - 1) * 88 + 104, d = catmull(pts);
    const dots = seg.map((st, i) => {
      const [x, y] = pts[i], isO = i === 0, isD = i === n - 1;
      let g = `<g class="st" style="animation-delay:${(.15 + i * .09).toFixed(2)}s">`;
      if (isO) g += `<circle class="pc" cx="${x}" cy="${y}" r="10" fill="${col}" stroke="var(--bg)" stroke-width="4"/><circle cx="${x}" cy="${y}" r="3.4" fill="#fff"/>`;
      else if (isD) g += `<circle class="pc spinr" cx="${x}" cy="${y}" r="16" fill="none" stroke="${col}" stroke-width="2.4" stroke-dasharray="4 6"/><circle class="pc" cx="${x}" cy="${y}" r="8.5" fill="var(--bg)" stroke="${col}" stroke-width="4"/><circle cx="${x}" cy="${y}" r="2.6" fill="${col}"/>`;
      else g += `<circle class="pc" cx="${x}" cy="${y}" r="6.5" fill="var(--bg)" stroke="${col}" stroke-width="3.5"/>`;
      const rt = x < 170, lx = x + (rt ? 17 : -17);
      g += `<text class="rl" x="${lx}" y="${y + 4}" text-anchor="${rt ? "start" : "end"}"><tspan x="${lx}" dy="0">${esc(st.name || "")}</tspan><tspan class="rl-c" x="${lx}" dy="15">کد ${fa(st.code || "—")}</tspan></text>`;
      g += `<circle class="hit" cx="${x}" cy="${y}" r="21" fill="transparent"/></g>`;
      return g;
    }).join("");
    const chip = (x, y, t) => `<g class="fi"><rect x="${x - 26}" y="${y - 13}" width="52" height="24" rx="9" fill="var(--bg)" stroke="#c8ccd1" stroke-width="1.2"/><text x="${x}" y="${y + 5}" text-anchor="middle" font-size="11" font-weight="800" fill="var(--acc)">${t}</text></g>`;
    const dur = Math.max(4, (n - 1) * 2.2).toFixed(1); // ثانیه — تقریبی
    return `<svg class="route-svg" dir="ltr" viewBox="0 0 ${W} ${H}" data-n="${n}">
      <path class="rp-bg fi" d="${d}"/><path class="rp draw" pathLength="1" d="${d}" style="stroke:${col}"/>
      <path class="rp-dash fi" d="${d}"/>
      ${chip(pts[0][0], pts[0][1] - 34, "مبدا")}${chip(pts[n - 1][0], pts[n - 1][1] + 40, "مقصد")}
      ${dots}
      <g id="busM"><animateMotion dur="${dur}s" repeatCount="indefinite" path="${d}" rotate="0"/><circle r="11" fill="#fff" stroke="${col}" stroke-width="4"/><circle r="3" fill="${col}"/></g>
    </svg>`;
  }

  function step4() {
    const o = S.origin || {}, d = S.dest || {}, ln = S.line || {};
    // شمارش ایستگاه‌های بین مبدا و مقصد روی خط (از لیست ایستگاه‌های خط).
    const sts = S.lineStations || [];
    const oi = sts.findIndex((s) => String(s.code) === String(o.code));
    const di = sts.findIndex((s) => String(s.code) === String(d.code));
    const segCount = (oi >= 0 && di >= 0) ? Math.abs(di - oi) + 1 : (sts.length || 0);
    const hops = (oi >= 0 && di >= 0) ? Math.abs(di - oi) : 0;
    const travelMin = hops * 3; // تخمینِ زمان سفر: ~۳ دقیقه به ازای هر ایستگاه میانی (داده‌ی واقعی هنوز نیست)
    // بازه‌ی ایستگاه‌های بین مبدا و مقصد (به‌ترتیبِ حرکت) برای ترسیمِ شماتیک مسیر.
    const seg = (oi >= 0 && di >= 0)
      ? (oi <= di ? sts.slice(oi, di + 1) : sts.slice(di, oi + 1).reverse())
      : [];
    const routeWrap = seg.length >= 2 ? `<div class="route-wrap">${routeSVG(seg, LINE_COLOR)}</div>` : "";
    return `<div class="sum">
        <div class="sum-top">
          <span class="lchip lg" style="--c:${LINE_COLOR}">${fa(ln.num || "—")}</span>
          <div class="sum-nodes" style="--c:${LINE_COLOR}">
            <div class="sn"><span class="sd o"></span>${esc(o.name || "")}</div>
            <div class="sn-l"></div>
            <div class="sn"><span class="sd d"></span>${esc(d.name || "")}</div>
          </div>
        </div>
        <div class="bus-eta-info">
          <i data-lucide="timer"></i>
          <span>زمان تقریبی رسیدن به ایستگاه مبدا: <b id="busEtaMin">در حال دریافت…</b></span>
        </div>
        <div class="sum-meta">
          <span><i data-lucide="map-pin"></i>${fa(segCount)} ایستگاه</span>
          <span><i data-lucide="clock"></i>~${fa(travelMin)} دقیقه</span>
          <span><i data-lucide="wallet"></i>کرایه: ${fa(0)} تومان</span>
        </div>
      </div>
      ${routeWrap}`;
  }

  // دریافت ETA‌ی زنده‌ی ایستگاه مبدا (Get_ETA از /api/station/<code>/eta) و به‌روزرسانیِ
  // «زمان تقریبی رسیدن به ایستگاه مبدا» در خلاصه‌ی مسیر. در خطا/خالی → «نامشخص».
  function fetchOriginEta() {
    const o = S.origin;
    if (!o || !o.code) return;
    const url = `/api/station/${encodeURIComponent(o.code)}/eta`;
    fetch(url)
      .then((r) => r.json().then((d) => ({ ok: r.ok, data: d })))
      .then(({ ok, data }) => {
        if (S.step !== 4) return; // مرحله عوض شده — نتیجه را دور بریز
        const el = document.getElementById("busEtaMin");
        if (!el) return;
        if (!ok) { el.textContent = "نامشخص"; return; }
        const eta = Array.isArray(data.eta) ? data.eta : [];
        const mins = eta.map((e) => e.minutes).filter((m) => m != null && m >= 0);
        if (!mins.length) { el.textContent = "نامشخص"; return; }
        const min = Math.min(...mins);
        el.textContent = min <= 0 ? "الان" : `~${fa(min)} دقیقه`;
      })
      .catch(() => {
        if (S.step !== 4) return;
        const el = document.getElementById("busEtaMin");
        if (el) el.textContent = "نامشخص";
      });
  }

  /* ---- اتصال رویدادها ---- */
  function wire() {
    const back = $("#backBtn");
    if (back) back.onclick = () => {
      if (S.step > 1) { S.step--; render(); }
      else go("home");
    };
    document.querySelectorAll(".stp.done").forEach((el) => {
      el.onclick = () => { S.step = +el.dataset.st; render(); };
    });
    const chg = document.querySelector('[data-act="chgOrigin"]');
    if (chg) chg.onclick = () => { S.origin = null; S.lines = null; S.line = null; S.lineStations = null; S.dest = null; S.step = 1; render(); };
    const chgLine = document.querySelector('[data-act="chgLine"]');
    if (chgLine) chgLine.onclick = () => { S.line = null; S.lineStations = null; S.dest = null; S.step = 2; render(); };

    if (S.step === 1) {
      const inp = $("#stIn");
      if (inp) { inp.addEventListener("input", onSearchInput); inp.focus(); }
      const qr = $("#qrScanBtn");
      if (qr) qr.onclick = () => futureToast();
      const loc = $("#locTg");
      if (loc) loc.onclick = () => {
        S.loc = !S.loc;
        loc.classList.toggle("on", S.loc);
        loc.innerHTML = `<i data-lucide="${S.loc ? "locate-fixed" : "map-pin-off"}"></i>`;
        icons();
        futureToast();
      };
      const res = $("#stRes");
      if (res) res.addEventListener("click", (e) => {
        const row = e.target.closest(".sres-row");
        if (!row) return;
        const s = STATIONS.find((x) => String(x.code) === String(row.dataset.code));
        if (s) selectOrigin(s);
      });
    }

    document.querySelectorAll(".line-card[data-line]").forEach((c) => {
      c.onclick = () => {
        const ln = (S.lines || []).find((x) => String(x.num) === String(c.dataset.line));
        if (ln) selectLine(ln);
      };
    });

    if (S.step === 3) {
      const sres = $("#screen .sres");
      if (sres) sres.addEventListener("click", (e) => {
        const row = e.target.closest(".sres-row");
        if (!row) return;
        const st = (S.lineStations || []).find((x) => String(x.code) === String(row.dataset.code));
        if (st) selectDest(st);
      });
    }

    if (S.step === 4) fetchOriginEta();
  }

  function futureToast() {
    if (window.toast) toast("این بخش در گام‌های بعد ساخته می‌شود", "info");
  }

  /* ---- جستجو: حداقل ۳ کاراکتر، دیبِاونس ۲ ثانیه‌ای؛ بدون لیست در لود اولیه ---- */
  function onSearchInput(e) {
    const inp = e.target;
    clearTimeout(searchTimer);
    const res = $("#stRes");
    if (!inp.value.trim()) { res.innerHTML = ""; return; }
    searchTimer = setTimeout(() => {
      const v = inp.value;
      if (norm(v).length < MIN_QUERY) {
        res.innerHTML = `<div class="load-tx">برای جستجو، حداقل ۳ کاراکتر وارد کنید…</div>`;
        return;
      }
      doSearch(v);
    }, SEARCH_DEBOUNCE_MS);
  }

  function doSearch(q) {
    const ql = norm(q);
    if (!ql) { $("#stRes").innerHTML = ""; return; }
    const list = STATIONS.filter((s) => {
      const name = norm(s.name);
      const code = norm(s.code);
      return name.includes(ql) || code === ql || code.startsWith(ql);
    });
    const shown = list.slice(0, RESULT_CAP);
    const res = $("#stRes");
    if (!list.length) {
      res.innerHTML = `<p class="qr-hint">ایستگاهی با این نام یا کد پیدا نشد</p>`;
    } else {
      const extra = list.length > RESULT_CAP
        ? `<div class="load-tx">+${fa(list.length - RESULT_CAP)} ایستگاه دیگر — برای محدود کردن، دقیق‌تر جستجو کنید.</div>`
        : "";
      res.innerHTML = `<div class="sres">${shown.map((s) =>
        `<button class="sres-row" type="button" data-code="${esc(s.code)}">
          <i data-lucide="map-pin"></i>
          <span class="sres-tx"><b>${esc(s.name || "بدون نام")} <span>(کد ${fa(s.code)})</span></b><span>ایستگاه اتوبوس</span></span>
        </button>`).join("")}</div>${extra}`;
    }
    icons();
  }

  /* ---- انتخاب مبدا → مرحله ۲ ---- */
  function selectOrigin(s) {
    S.origin = s;
    S.step = 2;
    S.lines = null;
    render();
    loadLines(s.code);
  }

  /* ---- انتخاب خط → مرحله‌ی ۳ (انتخاب مقصد) ---- */
  function selectLine(ln) {
    S.line = ln;
    S.step = 3;
    S.lineStations = null;
    S.dest = null;
    render();
    loadLineStations(ln.num);
  }

  async function loadLineStations(num) {
    try {
      const r = await fetch(`/api/bus-line/${encodeURIComponent(num)}/stations`);
      if (!r.ok) throw new Error("http " + r.status);
      const d = await r.json();
      S.lineStations = Array.isArray(d.stations) ? d.stations : [];
    } catch (e) {
      S.lineStations = [];
      if (window.toast) toast("دریافت ایستگاه‌های خط ناموفق بود", "alert-triangle");
    }
    if (S.step === 3) render();
  }

  function selectDest(st) {
    S.dest = st;
    S.step = 4;
    render();
  }

  async function loadStations() {
    try {
      const r = await fetch("/api/stations");
      if (!r.ok) throw new Error("http " + r.status);
      const d = await r.json();
      STATIONS = Array.isArray(d.stations) ? d.stations : [];
    } catch (e) {
      STATIONS = [];
    }
  }

  async function loadLines(code) {
    try {
      const r = await fetch(`/api/station/${encodeURIComponent(code)}/details`);
      if (!r.ok) throw new Error("http " + r.status);
      const d = await r.json();
      S.lines = Array.isArray(d.lines) ? d.lines : [];
    } catch (e) {
      S.lines = [];
    }
    if (S.step === 2) render();
  }
})();