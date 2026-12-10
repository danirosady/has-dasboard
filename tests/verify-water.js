// Uji widget tangki air (water level) via Chrome DevTools Protocol.
// Menjalankan: node tests\verify-water.js
const fs = require("fs");
const { spawn } = require("child_process");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9334;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function main() {
  const userDir = require("os").tmpdir() + "\\edge-cdp-water-profile";
  fs.rmSync(userDir, { recursive: true, force: true });
  const edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-port=" + PORT, "--user-data-dir=" + userDir,
    "--window-size=1500,1400", "about:blank",
  ], { stdio: "ignore" });

  let target = null;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(500);
    try {
      const res = await fetch("http://127.0.0.1:" + PORT + "/json/list");
      const list = await res.json();
      target = list.find((t) => t.type === "page");
    } catch (e) { /* belum siap */ }
  }
  if (!target) { console.log("FAIL: tidak bisa connect ke CDP"); edge.kill(); process.exit(1); }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const exceptions = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      exceptions.push(((d.exception && d.exception.description) || d.text) || "");
    }
  });
  await new Promise((r) => ws.addEventListener("open", r));

  function send(method, params) {
    return new Promise((resolve) => {
      const mid = ++id;
      pending.set(mid, resolve);
      ws.send(JSON.stringify({ id: mid, method: method, params: params || {} }));
    });
  }
  async function evaluate(expr) {
    const res = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (res.result && res.result.exceptionDetails) {
      return { error: JSON.stringify(res.result.exceptionDetails.exception && res.result.exceptionDetails.exception.description) };
    }
    return { value: res.result && res.result.result && res.result.result.value };
  }
  async function shot(name) {
    const res = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(__dirname + "\\" + name, Buffer.from(res.result.data, "base64"));
  }

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(2500);

  let fails = 0;
  function check(label, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) fails++;
    console.log((ok ? "PASS  " : "FAIL  ") + label + " => " + JSON.stringify(actual) + (ok ? "" : " (expected " + JSON.stringify(expected) + ")"));
  }
  function checkTruthy(label, actual) {
    const ok = !!actual;
    if (!ok) fails++;
    console.log((ok ? "PASS  " : "FAIL  ") + label + " => " + JSON.stringify(actual));
  }

  // Helper di dalam halaman: kartu tangki milik sebuah grup.
  const TANK_CARD = `(function(group){
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group !== group) continue;
      var cards = sections[i].querySelectorAll('.widget-card');
      for (var j=0;j<cards.length;j++){
        if (cards[j].dataset.type === 'water') return cards[j];
      }
    }
    return null;
  })`;

  // --- 1. Opsi tipe widget "water" ada di editor ---
  check("opsi water di editor", (await evaluate(
    "!!document.querySelector('#w-type option[value=\"water\"]')"
  )).value, true);

  // --- 1b. Template firmware memuat satu tangki per grup ---
  const tankPerGroup = (await evaluate(`(function(){
    var out = {};
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      var cards = sections[i].querySelectorAll('.widget-card[data-type="water"]');
      out[sections[i].dataset.group] = cards.length;
    }
    return out;
  })()`)).value;
  check("tangki per grup", tankPerGroup, { HYDRO1: 1 });

  // --- 2. Widget tangki muncul di grid ---
  const cardInfo = (await evaluate(`(function(){
    var c = ${TANK_CARD}('HYDRO1');
    if (!c) return null;
    return {
      type: c.dataset.type,
      title: c.querySelector('.widget-title').textContent,
      tank: !!c.querySelector('.tank'),
      waves: c.querySelectorAll('.tank-wave').length,
      readout: c.querySelector('.tank-readout').textContent,
      unit: c.querySelector('.tank-unit').textContent,
      clip: !!c.querySelector('clipPath rect')
    };
  })()`)).value;
  checkTruthy("widget tangki ada di grid", cardInfo);
  check("judul widget tangki", cardInfo && cardInfo.title, "Level Air Tangki");
  check("jumlah lapisan gelombang", cardInfo && cardInfo.waves, 2);
  check("satuan tangki", cardInfo && cardInfo.unit, "%");

  // --- 3. Mode demo: level terbaca dan permukaan air bergerak ---
  await evaluate("document.getElementById('sim-toggle').click(); true");
  await sleep(2600);
  const demo = (await evaluate(`(function(){
    var c = ${TANK_CARD}('HYDRO1');
    if (!c) return null;
    var water = c.querySelector('.tank-water');
    var svg = c.querySelector('.tank');
    var cs = getComputedStyle(water);
    return {
      readout: c.querySelector('.tank-readout').textContent,
      transform: cs.transform,
      water: svg.style.getPropertyValue('--water'),
      anim: getComputedStyle(c.querySelector('.tank-wave-front')).animationName
    };
  })()`)).value;
  console.log("  mode demo: " + JSON.stringify(demo));
  checkTruthy("readout level terisi", demo && demo.readout && demo.readout !== "--");
  checkTruthy("permukaan air digeser (translateY)", demo && /matrix\(1, 0, 0, 1, 0, /.test(demo.transform));
  check("animasi gelombang aktif", demo && demo.anim, "tank-drift");

  // --- 3b. Grup punya level tangki sendiri ---
  const perGroup = (await evaluate(`(function(){
    var out = {};
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      var cards = sections[i].querySelectorAll('.widget-card[data-type="water"]');
      if (!cards.length) continue;
      out[sections[i].dataset.group] = cards[0].querySelector('.tank-readout').textContent.trim();
    }
    return out;
  })()`)).value;
  console.log("  level per grup: " + JSON.stringify(perGroup));
  checkTruthy("level tiap grup terbaca", perGroup && Object.keys(perGroup).length === 1 &&
    Object.keys(perGroup).every((k) => perGroup[k] && perGroup[k] !== "--"));
  await shot("shot-water-demo.png");

  // --- 4. Gelombang benar-benar bergerak (matrix berubah antar waktu) ---
  const waveBefore = (await evaluate(
    "getComputedStyle(document.querySelector('.tank-wave-front')).transform"
  )).value;
  await sleep(600);
  const waveAfter = (await evaluate(
    "getComputedStyle(document.querySelector('.tank-wave-front')).transform"
  )).value;
  check("gelombang bergerak", waveBefore !== waveAfter, true);

  // --- 4b. Anti-flicker: geseran animasi HARUS sama dengan periode gelombang,
  //         kalau tidak, sambungan loop terlihat sebagai gunjengan patah. ---
  const waveMathRes = await evaluate(`(function(){
    var d = document.querySelector('.tank-wave-front path').getAttribute('d');
    var tokens = d.match(/[A-Z]|-?\\d+(?:\\.\\d+)?/g);
    var segs = [], cur = null, ctrl = null, cmd = '', i = 0;
    function f(v){ return parseFloat(v); }
    while (i < tokens.length) {
      var t = tokens[i];
      if (/^[A-Z]$/.test(t)) { cmd = t; i++; continue; }
      if (cmd === 'M') { cur = {x: f(t), y: f(tokens[i+1])}; i += 2; continue; }
      if (cmd === 'L') { cur = {x: f(t), y: f(tokens[i+1])}; i += 2; continue; }
      if (cmd === 'Q') {
        var cx = f(t), cy = f(tokens[i+1]);
        var x1 = f(tokens[i+2]), y1 = f(tokens[i+3]);
        segs.push({x0: cur.x, y0: cur.y, cx: cx, cy: cy, x1: x1, y1: y1});
        ctrl = {x: cx, y: cy}; cur = {x: x1, y: y1}; i += 4; continue;
      }
      if (cmd === 'T') {
        var tx = f(t), ty = f(tokens[i+1]);
        var rc = {x: 2 * cur.x - ctrl.x, y: 2 * cur.y - ctrl.y};
        segs.push({x0: cur.x, y0: cur.y, cx: rc.x, cy: rc.y, x1: tx, y1: ty});
        ctrl = rc; cur = {x: tx, y: ty}; i += 2; continue;
      }
      i++;
    }
    function yAt(x){
      for (var s = 0; s < segs.length; s++) {
        var g = segs[s];
        var lo = Math.min(g.x0, g.x1), hi = Math.max(g.x0, g.x1);
        if (x < lo - 1e-9 || x > hi + 1e-9) continue;
        // x(t) = (1-t)^2 x0 + 2t(1-t) cx + t^2 x1  -> selesaikan kuadrat
        var A = g.x0 - 2 * g.cx + g.x1;
        var B = 2 * (g.cx - g.x0);
        var C = g.x0 - x;
        var ts = [];
        if (Math.abs(A) < 1e-12) {
          if (Math.abs(B) > 1e-12) ts.push(-C / B);
        } else {
          var disc = B * B - 4 * A * C;
          if (disc >= 0) {
            var sq = Math.sqrt(disc);
            ts.push((-B + sq) / (2 * A), (-B - sq) / (2 * A));
          }
        }
        for (var ti = 0; ti < ts.length; ti++) {
          var t = ts[ti];
          if (t < -1e-9 || t > 1 + 1e-9) continue;
          var mu = 1 - t;
          return mu * mu * g.y0 + 2 * mu * t * g.cy + t * t * g.y1;
        }
      }
      return null;
    }
    // Cari periode terkecil yang membuat bentuk gelombang berulang.
    var period = null, maxDiff = null;
    for (var p = 10; p <= 130; p += 1) {
      var diff = 0, ok = true;
      for (var x = -70; x <= 230 - p; x += 0.5) {
        var a = yAt(x), b = yAt(x + p);
        if (a === null || b === null) { ok = false; break; }
        diff = Math.max(diff, Math.abs(a - b));
      }
      if (ok && diff < 0.01) { period = p; maxDiff = diff; break; }
    }
    // Geseran animasi dari keyframe CSS.
    var shift = null, kfList = [];
    for (var si = 0; si < document.styleSheets.length; si++) {
      var rules;
      try { rules = document.styleSheets[si].cssRules; } catch (e) { kfList.push('blocked'); continue; }
      if (!rules) { kfList.push('no-rules'); continue; }
      for (var ri = 0; ri < rules.length; ri++) {
        var rule = rules[ri];
        if (rule.type === 7) {
          kfList.push('kf:' + rule.name);
          for (var ki = 0; ki < rule.cssRules.length; ki++) {
            var kr = rule.cssRules[ki];
            var key = kr.keyText || kr.webkitKeyText;
            kfList.push('  ' + key + ' => ' + (kr.style.transform || kr.style.cssText));
            var m = /translateX\\((-?[\\d.]+)px\\)/.exec(kr.style.transform || '');
            // Keyframe ditulis "0%"/"100%", bukan "from"/"to".
            if (m && (key === 'to' || key === '100%')) shift = parseFloat(m[1]);
          }
        }
      }
    }
    var diff60 = 0;
    for (var q = -70; q <= 170; q += 1) {
      var qa = yAt(q), qb = yAt(q + 60);
      if (qa === null || qb === null) { diff60 = 'null@' + q; break; }
      diff60 = Math.max(diff60, Math.abs(qa - qb));
    }
    return { period: period, shift: shift, maxDiff: diff60, kf: kfList };
  })()`);
  if (waveMathRes.error) console.log("  ERROR: " + waveMathRes.error);
  const waveMath = waveMathRes.value;
  console.log("  matematika gelombang: " + JSON.stringify({ period: waveMath && waveMath.period, shift: waveMath && waveMath.shift, maxDiff: waveMath && waveMath.maxDiff }));
  check("periode gelombang terdeteksi", waveMath && waveMath.period, 60);
  check("geseran animasi = periode (loop seamless)", waveMath && waveMath.shift, -60);

  // --- 4c. Gelombang tetap menutup tangki setelah digeser periodenya ---
  const coverage = (await evaluate(`(function(){
    var d = document.querySelector('.tank-wave-front path').getAttribute('d');
    var nums = d.match(/-?\\d+(?:\\.\\d+)?/g).map(parseFloat);
    var minX = Math.min.apply(null, nums), maxX = Math.max.apply(null, nums);
    var shift = -60;
    var tankLeft = 32, tankRight = 128;
    return {
      coverLeft: minX + shift <= tankLeft,
      coverRight: maxX + shift >= tankRight
    };
  })()`)).value;
  check("gelombang menutup sisi kiri tangki", coverage && coverage.coverLeft, true);
  check("gelombang menutup sisi kanan tangki", coverage && coverage.coverRight, true);

  // --- 5. Nilai rendah -> warna air merah (zona bawah) ---
  // Matikan mode demo dulu, supaya tick simulator tidak menimpa nilai paksa.
  await evaluate("document.getElementById('sim-toggle').click(); true");
  await sleep(400);
  const low = (await evaluate(`(function(){
    var c = ${TANK_CARD}('HYDRO1');
    if (!c) return null;
    window.Widgets.updateWidget(c, {
      type:'water', title:'Level Air Tangki', unit:'%', decimals:0, min:0, max:100,
      color:'#38BDF8', zones:{ warn:85, crit:95, warnLow:30, critLow:20 },
      lastValue:12, lastSeen:Date.now(), state:'ok'
    });
    var svg = c.querySelector('.tank');
    return {
      water: svg.style.getPropertyValue('--water'),
      readout: c.querySelector('.tank-readout').textContent,
      fill: c.querySelector('.tank-readout').style.fill
    };
  })()`)).value;
  console.log("  level rendah: " + JSON.stringify(low));
  check("warna air saat level rendah", low && low.water, "#F87171");
  check("readout level rendah", low && low.readout, "12");
  await sleep(700);
  await shot("shot-water-low.png");

  // --- 6. Level normal -> warna kembali ke warna widget ---
  const normal = (await evaluate(`(function(){
    var c = ${TANK_CARD}('HYDRO1');
    if (!c) return null;
    window.Widgets.updateWidget(c, {
      type:'water', title:'Level Air Tangki', unit:'%', decimals:0, min:0, max:100,
      color:'#38BDF8', zones:{ warn:85, crit:95, warnLow:30, critLow:20 },
      lastValue:60, lastSeen:Date.now(), state:'ok'
    });
    return c.querySelector('.tank').style.getPropertyValue('--water');
  })()`)).value;
  check("warna air saat level normal", normal, "#38BDF8");

  // --- 7. Migrasi: layout lama tanpa widget tangki -> tangki ditambahkan ---
  await evaluate(`(function(){
    localStorage.setItem('fap_widgets', JSON.stringify([
      { id:'old1', type:'gauge', title:'Air Temperature', topic:'hydro/telemetry', path:'temperature',
        unit:'C', decimals:1, min:0, max:50, zones:null, color:'#2DD4BF', staleMs:30000 }
    ]));
    localStorage.removeItem('fap_settings');
    return true;
  })()`);
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(2200);
  const migrated = (await evaluate(`(function(){
    var list = JSON.parse(localStorage.getItem('fap_widgets'));
    return list.filter(function(w){ return w.type === 'water'; }).length;
  })()`)).value;
  check("migrasi menambah widget tangki", migrated, 1);

  // --- 8. Widget tangki yang dihapus user tidak kembali setelah reload ---
  await evaluate(`(function(){
    var list = JSON.parse(localStorage.getItem('fap_widgets'));
    localStorage.setItem('fap_widgets', JSON.stringify(list.filter(function(w){ return w.type !== 'water'; })));
    return true;
  })()`);
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(2200);
  const afterDelete = (await evaluate(`(function(){
    var list = JSON.parse(localStorage.getItem('fap_widgets'));
    return list.filter(function(w){ return w.type === 'water'; }).length;
  })()`)).value;
  check("tangki dihapus tidak muncul lagi", afterDelete, 0);

  // --- 9. Tambah widget tangki lewat editor ---
  await evaluate(`(function(){
    document.getElementById('btn-add').click();
    return true;
  })()`);
  await sleep(400);
  const added = (await evaluate(`(function(){
    document.getElementById('w-type').value = 'water';
    document.getElementById('w-type').dispatchEvent(new Event('change'));
    document.getElementById('w-title').value = 'Tangki Uji';
    document.getElementById('w-topic').value = 'hydro/telemetry';
    document.getElementById('w-path').value = 'waterLevel';
    document.getElementById('w-unit').value = '%';
    document.getElementById('w-min').value = '0';
    document.getElementById('w-max').value = '100';
    document.getElementById('widget-form').dispatchEvent(new Event('submit', {cancelable:true, bubbles:true}));
    var c = null;
    var cards = document.querySelectorAll('.widget-card[data-type="water"]');
    for (var i=0;i<cards.length;i++){
      if (cards[i].querySelector('.widget-title').textContent === 'Tangki Uji'){ c = cards[i]; break; }
    }
    return { title: c ? c.querySelector('.widget-title').textContent : null, modalHidden: document.getElementById('editor-modal').hidden };
  })()`)).value;
  check("tambah widget tangki lewat editor", added && added.title, "Tangki Uji");
  check("editor tertutup setelah simpan", added && added.modalHidden, true);

  // --- 10. Upgrade: instalasi lama yang sudah pakai template GH versi lama
  //         (widget "Ultrasonic" gauge) -> tangki, grup & topic tetap ---
  const oldTemplate = (await evaluate(`(function(){
    var defs = window.AppConfig.DEFAULT_WIDGETS;
    var out = [];
    for (var i=0;i<defs.length;i++){
      var w = JSON.parse(JSON.stringify(defs[i]));
      if (w.path === 'waterLevel'){
        // Template GH versi lama: gauge ultrasonic (jarak cm).
        w.type = 'gauge';
        w.title = 'Ultrasonic';
        w.path = 'ultrasonic';
        w.unit = 'cm';
        w.decimals = 1;
        w.min = 0;
        w.max = 300;
        w.zones = { warn: 200, crit: 280 };
      }
      out.push(w);
    }
    return out;
  })()`)).value;

  await evaluate(`(function(){
    localStorage.setItem('fap_widgets', ${JSON.stringify(JSON.stringify(oldTemplate))});
    localStorage.setItem('fap_settings', JSON.stringify({
      version: 1, simMode: false,
      switchAdded: true, lowerZonesAdded: true, waterAdded: true,
      groupsAdded: true, groupTopicsAdded: true, ghTemplateAdded: true,
      groups: ['HYDRO1'], collapsedGroups: [],
      groupTopics: { HYDRO1: window.AppConfig.FIRMWARE_ROOT }
    }));
    return true;
  })()`);
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(2200);
  const upgraded = (await evaluate(`(function(){
    var list = JSON.parse(localStorage.getItem('fap_widgets'));
    var root = window.AppConfig.FIRMWARE_ROOT;
    var out = { ultrasonic: 0, groups: {}, bad: [] };
    for (var i=0;i<list.length;i++){
      if (list[i].path === 'ultrasonic') out.ultrasonic++;
      if (list[i].type === 'water'){
        out.groups[list[i].group] = list[i].path;
        if (list[i].path !== 'waterLevel' || list[i].unit !== '%' ||
            list[i].topic !== root + '/telemetry') out.bad.push(list[i].group);
      }
    }
    return out;
  })()`)).value;
  console.log("  upgrade: " + JSON.stringify(upgraded));
  check("ultrasonic lama tidak tersisa", upgraded && upgraded.ultrasonic, 0);
  check("tangki per grup hasil upgrade", upgraded && upgraded.groups, {
    HYDRO1: "waterLevel",
  });
  check("path, satuan & topic tangki benar", upgraded && upgraded.bad, []);
  const upgradedUi = (await evaluate(`(function(){
    var out = {};
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      var cards = sections[i].querySelectorAll('.widget-card[data-type="water"]');
      out[sections[i].dataset.group] = cards.length;
    }
    return out;
  })()`)).value;
  check("tangki ter-render di tiap grup", upgradedUi, { HYDRO1: 1 });

  check("tidak ada exception", exceptions.length, 0);
  exceptions.forEach((e) => console.log("  ! " + e.split("\n")[0]));

  console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
  ws.close();
  edge.kill();
  process.exit(fails === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
