/* ================= مسیریاب ترکیبی (صفحه‌ی /plan) ================= */
/* موتور دایکسترا روی شبکه‌ی چندوجهی (اتوبوس + BRT + مترو + دوچرخه) با legs سوار/پیاده/انتقال.
   داده‌ی شبکه (ایستگاه‌ها/خطوط) از RA_DATA.network (data/network.json) و قیمت‌ها از
   RA_DATA.prices (data/price_line_bus.json) — هیچ دیتای hardcode‌شده‌ای در این فایل نیست.
   هلپرهای $, fa, faMoney, faTime, icons, toast, openLocSheet از app.js (بارگذاری‌شده در base). */
(() => {
  const NET = (window.RA_DATA && RA_DATA.network) || { stations: {}, lines: {} };
  const ST = NET.stations;                          // {sid: {n, code, lat, lng, addr, lines, dock}}
  const LINES = {};                                  // {id: {..., id}} — id از کلید
  for (const id in NET.lines) LINES[id] = Object.assign({ id }, NET.lines[id]);

  const FARE = { bus: 5000, brt: 6000, metro: 3000, bike: 3000 }; // مترو ۳٬۰۰۰ ثابت؛ bus/brt fallback
  const typeFa = { bus: 'اتوبوس', brt: 'BRT', metro: 'مترو', bike: 'دوچرخه', walk: 'پیاده' };
  const typeWord = { bus: 'اتوبوس', brt: 'BRT', metro: 'مترو' };
  const typeIc = { bus: 'bus', brt: 'bus-front', metro: 'train-front', bike: 'bike', walk: 'footprints' };

  /* فاصله‌ی واقعی بین دو ایستگاه (haversine، کیلومتر) — برای یال‌های پیاده/دوچرخه. */
  const haversine = (a, b) => {
    const R = 6371, r = d => d * Math.PI / 180;
    const dLat = r(b[0] - a[0]), dLng = r(b[1] - a[1]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const distKm = (a, b) => haversine([ST[a].lat, ST[a].lng], [ST[b].lat, ST[b].lng]);
  function nearestStation(pt) {
    let best = null, bd = Infinity;
    for (const sid in ST) { const d = haversine(pt, [ST[sid].lat, ST[sid].lng]); if (d < bd) { bd = d; best = sid; } }
    return { sid: best, dist: bd };
  }

  /* قیمت واقعی: مترو ۳٬۰۰۰ ثابت؛ اتوبوس/BRT از RA_DATA.prices (data/price_line_bus.json)
     بر اساس شماره‌ی خط + ساعت (آخرین startTime <= اکنون). fallback به FARE اگر خط در JSON نبود. */
  function priceForLine(num) {
    const P = (window.RA_DATA && RA_DATA.prices) || {};
    const entries = [...(P[String(num)] || [])].sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
    if (!entries.length) return null;
    const now = new Date(), cur = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    let best = entries[0];
    for (const e of entries) {
      const [h, m, s] = (e.startTime || '0:0:0').split(':').map(Number);
      if ((h || 0) * 3600 + (m || 0) * 60 + (s || 0) <= cur) best = e;
    }
    return best.amount;
  }
  const legFare = l => {
    if (l.kind === 'ride') {
      const L = LINES[l.line];
      if (L.type === 'metro') return 3000; // مترو: کرایه ثابت ۳٬۰۰۰ تومان
      const p = priceForLine(L.num); return p != null ? p : FARE[L.type];
    }
    return l.kind === 'bike' ? FARE.bike : 0;
  };

  function pageHead(title, sub) {
    return `<header class="p-head"><button class="icon-btn" id="backBtn"><i data-lucide="arrow-right"></i></button>
    <div class="ph-tx"><h1>${title}</h1><p>${sub}</p></div></header>`;
  }
  const lineChip = (lid, lg = false) => { const L = LINES[lid]; return `<span class="lchip ${lg ? 'lg' : ''}" style="--c:${L.color}">${fa(L.num)}</span>`; };

  /* ================= موتور مسیریابی ترکیبی (دایکسترا) ================= */
  /* گره‌ها: sid@src (ایستگاه) و sid@lid (روی خط). خروجی: legs[] + total(دقیقه) + fare(تومان).
     thresholds بر اساس کیلومتر: پیاده ≤ walkMax، دوچرخه bikeMin–bikeMax.
     walkF/bikeF = min/km (۱۲ ≈ ۵km/h پیاده، ۴ ≈ ۱۵km/h دوچرخه)، bikeC = زمان آماده‌سازی. */
  function planTrip(fromId, toId, modes, strat) {
    const P = {
      fast : { wait:{bus:6,brt:4,metro:5}, ride:{bus:2.6,brt:2.2,metro:1.9}, walkF:12, bikeF:4,  bikeC:1.5, walkMax:2.5, bikeMin:0.8, bikeMax:12 },
      cheap: { wait:{bus:5,brt:5,metro:10}, ride:{bus:2.4,brt:2.4,metro:2.0}, walkF:12, bikeF:4,  bikeC:1.5, walkMax:2.5, bikeMin:0.8, bikeMax:12 },
      green: { wait:{bus:8,brt:6,metro:4},  ride:{bus:3.0,brt:2.6,metro:1.8}, walkF:13, bikeF:3.5, bikeC:1.2, walkMax:3.0, bikeMin:0.5, bikeMax:15 },
    }[strat];
    const start = fromId + '@src', dmap = new Map([[start, 0]]), prev = new Map(), done = new Set(), pq = [[0, start]];
    const relax = (nk, cost, act, pk) => {
      const cur = dmap.get(nk);
      if (cur == null || cost < cur) { dmap.set(nk, cost); prev.set(nk, { act, pk }); pq.push([cost, nk]); }
    };
    while (pq.length) {
      pq.sort((a, b) => a[0] - b[0]);
      const [d, k] = pq.shift();
      if (done.has(k)) continue; done.add(k);
      const [sid, ctx] = k.split('@');
      if (ctx === 'src') {
        for (const lid of ST[sid].lines) { const L = LINES[lid]; if (!modes[L.type]) continue;
          relax(sid + '@' + lid, d + P.wait[L.type], { a: 'board', line: lid, wait: P.wait[L.type] }, k); }
        for (const o in ST) { if (o === sid) continue; const dd = distKm(sid, o);
          if (dd <= P.walkMax) relax(o + '@src', d + dd * P.walkF + .4, { a: 'walk', from: sid, to: o, mins: dd * P.walkF + .4 }, k); }
        if (modes.bike && ST[sid].dock) for (const o in ST) {
          if (o === sid || !ST[o].dock) continue; const dd = distKm(sid, o);
          if (dd > P.bikeMin && dd <= P.bikeMax) relax(o + '@src', d + P.bikeC + dd * P.bikeF, { a: 'bike', from: sid, to: o, mins: P.bikeC + dd * P.bikeF }, k); }
      } else {
        const L = LINES[ctx], idx = L.stops.indexOf(sid);
        for (const j of [idx - 1, idx + 1]) { if (j < 0 || j >= L.stops.length) continue;
          relax(L.stops[j] + '@' + ctx, d + P.ride[L.type], { a: 'ride', line: ctx }, k); }
        relax(sid + '@src', d + 1, { a: 'alight' }, k);
      }
    }
    if (!dmap.has(toId + '@src')) return null;
    const total = dmap.get(toId + '@src') + 3;
    const steps = []; let k = toId + '@src';
    while (k && k !== start) { const p = prev.get(k); if (!p) break; steps.unshift({ node: k, act: p.act, cost: dmap.get(k) - (dmap.get(p.pk) || 0) }); k = p.pk; }
    const legs = []; let cur = null;
    for (const s of steps) {
      const a = s.act, [sid] = s.node.split('@');
      if (a.a === 'board') { if (cur) legs.push(cur); cur = { kind: 'ride', line: a.line, from: sid, to: sid, stops: 0, mins: 0, wait: a.wait }; }
      else if (a.a === 'ride') { if (!cur) cur = { kind: 'ride', line: a.line, from: sid, to: sid, stops: 0, mins: 0, wait: 0 }; cur.stops++; cur.mins += s.cost; cur.to = sid; }
      else if (a.a === 'alight') { if (cur) { legs.push(cur); cur = null; } }
      else { if (cur) { legs.push(cur); cur = null; } legs.push({ kind: a.a, from: a.from, to: a.to, mins: a.mins }); }
    }
    if (cur) legs.push(cur);
    let fare = legs.reduce((s, l) => s + legFare(l), 0);
    const rideTypes = new Set(legs.filter(l => l.kind === 'ride').map(l => LINES[l.line].type));
    if (rideTypes.size > 1) fare *= .8; // تخفیف بلیت ترکیبی
    return { legs, total, fare, fromId, toId };
  }

  /* ================= وضعیت + رندر ================= */
  const C = { from: null, to: null, modes: { bus: true, brt: true, metro: true, bike: true }, loading: false, results: null, active: 0 };

  function runPlanner() {
    if (!C.from || !C.to) { C.loading = false; C.results = null; renderCombo(); return; }
    C.loading = true; C.results = null; renderCombo();
    setTimeout(() => {
      // چند مسیر متمایز: زیرمجموعه‌های مختلف از حالت‌های مجاز کاربر → مسیر ۱/۲/۳.
      // با کلیک روی هر دکمه‌ی modes، C.modes به‌روز می‌شود و variantها احترام به toggle می‌گذارند.
      const variants = [
        { modes: { ...C.modes }, strat: 'fast' },                  // همه (سریع‌ترین کلی)
        { modes: { ...C.modes, bike: false }, strat: 'fast' },     // بدون دوچرخه (فقط حمل‌ونقل عمومی)
        { modes: { ...C.modes, metro: false }, strat: 'cheap' },   // بدون مترو (سطحی + اقتصادی)
      ];
      const cls = ['#c98a35', '#2e8ba0', '#6b46c1']; // مسیر ۱ نارنجی (مطابق نمونه‌ی کاربر)…
      const seen = new Set(); C.results = []; let idx = 0;
      for (const v of variants) {
        if (C.results.length >= 3) break;
        const r = planTrip(C.from, C.to, v.modes, v.strat);
        if (!r) continue;
        const key = r.legs.map(l => l.kind + (l.line || '') + l.from + l.to).join('>');
        if (seen.has(key)) continue; seen.add(key);
        idx += 1; r.label = 'مسیر ' + fa(idx); r.bcl = cls[idx - 1];
        C.results.push(r);
      }
      C.active = 0; C.loading = false;
      if (!C.results.length) toast('با سرویس‌های انتخابی مسیری پیدا نشد — حداقل یک سرویس را فعال کنید', 'info');
      renderCombo();
    }, 800);
  }

  function comboResults() {
    const strip = r => `<span class="opt-strip">${r.legs.map(l => {
      const w = Math.max(10, Math.round(l.mins / r.total * 100));
      const col = l.kind === 'ride' ? LINES[l.line].color : l.kind === 'bike' ? '#4f9159' : '#98a89b';
      const ic = l.kind === 'ride' ? typeIc[LINES[l.line].type] : typeIc[l.kind === 'bike' ? 'bike' : 'walk'];
      return `<span class="seg" style="background:${col};width:${w}%"><i data-lucide="${ic}"></i></span>`;
    }).join('')}</span>`;
    const tlItem = (ic, col, b, sub, wt = '') => `<div class="tl-i">
      <span class="tl-ic" ${col ? `style="color:${col}"` : ''}><i data-lucide="${ic}"></i></span>
      <div class="tl-tx"><b>${b}</b>${sub ? `<span>${sub}</span>` : ''}${wt}</div></div>`;
    const timeline = r => `<div class="opt-bd"><div class="tl">${r.legs.map((l, i) => {
      let h = '';
      if (i > 0 && l.kind === 'ride' && r.legs[i - 1].kind === 'ride') {
        const L2 = LINES[l.line];
        h += tlItem('repeat', '#c98a35', `در «${ST[r.legs[i - 1].to].n}» به ${L2.title} منتقل شو`, '');
      }
      if (l.kind === 'walk') h += tlItem('footprints', '', `${fa(Math.round(l.mins))} دقیقه پیاده تا «${ST[l.to].n}»`, '');
      else if (l.kind === 'bike') h += tlItem('bike', '#4f9159', `دوچرخه بگیر و تا «${ST[l.to].n}» رکاب بزن`, `از دوک ${ST[l.from].n} · ~${fa(Math.round(l.mins))} دقیقه`);
      else if (l.kind === 'ride') {
        const L = LINES[l.line], idx = L.stops.indexOf(l.from);
        const towards = L.stops.indexOf(l.to) > idx ? L.to : L.from; // جهت واقعی حرکت روی خط
        h += tlItem(typeIc[L.type], L.color,
          `سوار ${L.title} شو`,
          `به سمت ${towards} · ${ST[l.from].n} → ${ST[l.to].n}<br>${fa(l.stops)} ایستگاه · ~${fa(Math.round(l.wait + l.mins))} دقیقه`,
          `<span class="wt"><i data-lucide="clock"></i>زمان رسیدن ${typeWord[L.type]} به ایستگاه ${fa(Math.round(l.wait))} دقیقه</span>`);
      }
      return h;
    }).join('')}
      ${tlItem('flag', '#35805a', `به «${ST[C.to].n}» رسیدی`, 'پیاده نهایی ~۳ دقیقه')}</div></div>`;
    return C.results.map((r, i) => `<div class="opt">
      <button class="opt-h" data-opt="${i}">
        <span class="opt-b" style="background:${r.bcl}">${r.label}</span>
        <i data-lucide="chevron-down" class="opt-chev ${C.active === i ? 'rot' : ''}"></i>
      </button>
      <div style="padding:0 16px">${strip(r)}
        <div class="opt-m"><b>${fa(Math.round(r.total))} دقیقه</b>
          <span>${faMoney(r.fare)} تومان${r.legs.filter(l => l.kind === 'ride').length > 1 ? ' · بلیت ترکیبی ۲۰٪ تخفیف' : ''}</span></div>
      </div>
      ${C.active === i ? timeline(r) : ''}
    </div>`).join('');
  }

  // باز کردن نقشه‌ی انتخاب نقطه (همان نقشه‌ی خانه) + بازنویسی دکمه‌ی تأیید برای /plan:
  // نقطه‌ی انتخاب‌شده → نزدیک‌ترین ایستگاه شبکه‌ی ترکیبی → به‌روزرسانی from/to + مسیریابی مجدد.
  function planPick(key) {
    if (typeof openLocSheet !== 'function') { toast('انتخاب روی نقشه در دسترس نیست', 'info'); return; }
    openLocSheet(key);
    const conf = $('#locConfirm');
    if (conf) conf.onclick = () => {
      if (typeof locChosen === 'undefined' || !locChosen) return;
      const sid = nearestStation([locChosen.lat, locChosen.lng]).sid;
      if (sid) { if (key === 'from') C.from = sid; else C.to = sid; }
      if (typeof destroyLocMap === 'function') destroyLocMap();
      if (typeof closeSheet === 'function') closeSheet();
      runPlanner();
    };
  }

  function renderCombo() {
    const fromN = C.from ? ST[C.from].n : 'انتخاب مبدأ';
    const toN = C.to ? ST[C.to].n : 'انتخاب مقصد';
    const modes = [['bus', 'اتوبوس', 'bus'], ['brt', 'BRT', 'bus-front'], ['metro', 'مترو', 'train-front'], ['bike', 'دوچرخه', 'bike']];
    const sameErr = (C.from && C.to && C.from === C.to);
    const hasPts = !!(C.from && C.to);
    $('#screen').innerHTML = `<div class="page">${pageHead('مسیریاب ترکیبی', 'سفر چندسرویسی با اتوبوس، مترو، BRT و دوچرخه')}
      <div class="pick" style="position:relative">
        <button class="pf pf-set" type="button" data-f="from"><i data-lucide="circle-dot"></i>${fromN}</button>
        <div class="pf-mid"></div>
        <button class="pf pf-set" type="button" data-f="to"><i data-lucide="flag"></i>${toN}</button>
      </div>
      ${sameErr ? `<p class="qr-hint">مبدا و مقصد به یک ایستگاه نزدیک‌اند — نقاط دیگری را روی نقشه انتخاب کنید.</p>` : ''}
      ${!sameErr && hasPts ? `<p class="lbl">سرویس‌های مجاز در سفر:</p>
      <div class="modes">${modes.map(m => `<button class="mt ${C.modes[m[0]] ? 'on' : ''}" data-m="${m[0]}" type="button"><i data-lucide="${m[2]}"></i>${m[1]}</button>`).join('')}</div>` : ''}
      ${!hasPts && !sameErr ? `<p class="qr-hint">برای شروع، مبدأ و مقصد را روی نقشه انتخاب کنید.</p>` : ''}
      ${C.loading ? `<div style="padding:26px 0 10px"><div class="spin"></div><p class="load-tx">در حال جستجوی بهترین ترکیب سرویس‌ها…</p></div>` : ''}
      ${C.results && !sameErr ? comboResults() : ''}
    </div>`;
    icons();
    const back = $('#backBtn'); if (back) back.onclick = () => location.href = '/';
    document.querySelectorAll('.pick .pf[data-f]').forEach(el => el.onclick = () => planPick(el.dataset.f));
    document.querySelectorAll('.mt').forEach(el => el.onclick = () => { if (!sameErr && hasPts) { C.modes[el.dataset.m] = !C.modes[el.dataset.m]; runPlanner(); } });
    document.querySelectorAll('.opt-h').forEach(el => el.onclick = () => { C.active = +el.dataset.opt; renderCombo(); });
  }

  /* ================= شروع ================= */
  // صفحه‌ی /plan بدون نوار پایین (dock) است — از shell مشترک حذف می‌شود.
  const dock = $('#dock'); if (dock) dock.remove();

  // مبدأ/مقصد فقط از کوئری (آمده از صفحه‌ی خانه یا لینک مستقیم) — هیچ مسیر پیش‌فرضی نیست.
  // بدون کوئری، کاربر خودش مبدأ/مقصد را روی نقشه انتخاب می‌کند.
  const qs = new URLSearchParams(location.search);
  const fp = qs.get('from'), tp = qs.get('to');
  if (fp && tp) {
    const fromPt = fp.split(',').map(Number), toPt = tp.split(',').map(Number);
    C.from = nearestStation(fromPt).sid;
    C.to = nearestStation(toPt).sid;
  }
  runPlanner();
})();