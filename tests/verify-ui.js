// Uji UI via Chrome DevTools Protocol (Edge headless + remote debugging).
// Menjalankan: node broker/verify-ui.js
const fs = require("fs");
const { spawn } = require("child_process");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9333;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function main() {
  const userDir = require("os").tmpdir() + "\\edge-cdp-profile";
  fs.rmSync(userDir, { recursive: true, force: true });
  const edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-port=" + PORT, "--user-data-dir=" + userDir,
    "--window-size=1500,1200", "about:blank",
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
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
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
  function sameColor(actual, expectedHex) {
    const m = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(String(actual || ""));
    if (!m) return false;
    const hex = "#" + [1, 2, 3]
      .map((i) => Number(m[i]).toString(16).padStart(2, "0"))
      .join("");
    return hex.toLowerCase() === expectedHex.toLowerCase();
  }
  function checkColor(label, actual, expectedHex) {
    const ok = sameColor(actual, expectedHex);
    if (!ok) fails++;
    console.log((ok ? "PASS  " : "FAIL  ") + label + " => " + JSON.stringify(actual) + (ok ? "" : " (expected " + expectedHex + ")"));
  }

  // --- 1. Field editor baru ada ---
  check("input warnLow ada", (await evaluate("!!document.getElementById('w-warnlow')")).value, true);
  check("input critLow ada", (await evaluate("!!document.getElementById('w-critlow')")).value, true);

  // --- 2. Buka editor gauge pH, isi batas bawah, cek form terisi ---
  await evaluate("window.App && window.__openEditor ? 0 : 0");
  const openPh = await evaluate(`(function(){
    var cards = document.querySelectorAll('.widget-card');
    for (var i=0;i<cards.length;i++){
      if (cards[i].querySelector('.widget-title').textContent.toLowerCase().indexOf('ph')>=0){
        cards[i].querySelector('[data-act="edit"]').click();
        return cards[i].querySelector('.widget-title').textContent;
      }
    }
    return 'not-found';
  })()`);
  console.log("  edit widget: " + JSON.stringify(openPh.value));
  await sleep(400);
  check("modal terbuka", (await evaluate("!document.getElementById('editor-modal').hidden")).value, true);
  check("nilai warn low terisi", (await evaluate("document.getElementById('w-warnlow').value")).value, "5.5");
  check("nilai crit low terisi", (await evaluate("document.getElementById('w-critlow').value")).value, "5");
  check("nilai warn atas terisi", (await evaluate("document.getElementById('w-warn').value")).value, "7");
  await shot("shot-editor.png");

  // --- 3. Simpan dengan batas bawah diubah ---
  const saved = await evaluate(`(function(){
    var wl = document.getElementById('w-warnlow');
    wl.value = '5.2';
    document.getElementById('widget-form').dispatchEvent(new Event('submit', {cancelable:true, bubbles:true}));
    return true;
  })()`);
  await sleep(600);
  const stored = await evaluate(`(function(){
    var raw = localStorage.getItem('fap_widgets');
    var list = JSON.parse(raw);
    for (var i=0;i<list.length;i++) if (list[i].path==='ph') return list[i].zones;
    return null;
  })()`);
  check("zona pH tersimpan", stored.value, { warn: 7, crit: 8, warnLow: 5.2, critLow: 5 });

  // --- 4. Validasi: critLow >= warnLow ditolak ---
  const invalid = await evaluate(`(function(){
    var cards = document.querySelectorAll('.widget-card');
    for (var i=0;i<cards.length;i++){
      if (cards[i].querySelector('.widget-title').textContent === 'pH Level'){
        cards[i].querySelector('[data-act="edit"]').click();
        break;
      }
    }
    return true;
  })()`);
  await sleep(400);
  const errMsg = await evaluate(`(function(){
    document.getElementById('w-warnlow').value = '4';
    document.getElementById('w-critlow').value = '6';
    document.getElementById('widget-form').dispatchEvent(new Event('submit', {cancelable:true, bubbles:true}));
    var e = document.getElementById('w-error');
    return e.hidden ? null : e.textContent;
  })()`);
  check("validasi warn<= < crit<= ditolak", typeof errMsg.value, "string");
  console.log("  pesan: " + errMsg.value);
  await evaluate("document.getElementById('w-cancel').click()");

  // --- 5. Mode demo: nilai di bawah batas bawah -> warna merah ---
  const colorCheck = await evaluate(`(function(){
    var w = { color:'#38BDF8', zones:{ warn:7, crit:8, warnLow:5.5, critLow:5.0 } };
    return {
      below: window.Widgets.zoneColor(w, 4.5),
      lowWarn: window.Widgets.zoneColor(w, 5.2),
      ok: window.Widgets.zoneColor(w, 6.2),
      highWarn: window.Widgets.zoneColor(w, 7.4),
      highCrit: window.Widgets.zoneColor(w, 8.5)
    };
  })()`);
  check("warna saat demo nilai rendah", colorCheck.value, {
    below: "#F87171", lowWarn: "#FBBF24", ok: "#38BDF8", highWarn: "#FBBF24", highCrit: "#F87171",
  });

  // --- 6. Mode demo aktif: gauge pH/ek warnLow di bawah ---
  await evaluate(`(function(){
    document.getElementById('sim-toggle').click();
    return true;
  })()`);
  await sleep(2600);
  const simState = await evaluate(`(function(){
    var cards = document.querySelectorAll('.widget-card');
    var out = {};
    for (var i=0;i<cards.length;i++){
      var t = cards[i].querySelector('.widget-title').textContent;
      var read = cards[i].querySelector('.gauge-readout');
      var band = cards[i].querySelector('.gauge-zones');
      if (read) out[t] = { value: read.textContent, bands: band ? band.childElementCount : 0 };
    }
    return out;
  })()`);
  console.log("  mode demo: " + JSON.stringify(simState.value));
  check("pH punya 4 pita zona", simState.value["pH Level"].bands, 4);
  await shot("shot-demo.png");

  // --- 7. Nilai dipaksakan di bawah batas bawah -> jarum/arc merah ---
  const forced = await evaluate(`(function(){
    var cards = document.querySelectorAll('.widget-card');
    for (var i=0;i<cards.length;i++){
      if (cards[i].querySelector('.widget-title').textContent === 'pH Level'){
        var card = cards[i];
        var svg = card.querySelector('.gauge');
        var w = { color:'#38BDF8', zones:{ warn:7, crit:8, warnLow:5.5, critLow:5.0 } };
        window.Widgets.updateWidget(card, {
          type:'gauge', title:'pH Level', unit:'pH', decimals:2, min:0, max:14,
          color:'#38BDF8', zones:w.zones, lastValue:4.2, lastSeen:Date.now(), state:'ok'
        });
        return {
          stroke: svg.querySelector('.gauge-value').style.stroke,
          needle: svg.querySelector('.gauge-needle').style.stroke,
          readout: svg.querySelector('.gauge-readout').textContent
        };
      }
    }
    return null;
  })()`);
  checkColor("nilai di bawah critLow -> arc merah", forced.value && forced.value.stroke, "#F87171");
  checkColor("nilai di bawah critLow -> jarum merah", forced.value && forced.value.needle, "#F87171");
  check("readout nilai rendah", forced.value && forced.value.readout, "4.20");
  await sleep(700); // tunggu transisi stroke CSS selesai
  await shot("shot-lowvalue.png");

  // --- 8. Widget number ikut warna saat di bawah batas bawah ---
  // Template GH tidak memuat widget number, jadi dibuatkan satu dulu.
  await evaluate(`(function(){
    document.getElementById('btn-add').click();
    return true;
  })()`);
  await sleep(400);
  await evaluate(`(function(){
    document.getElementById('w-type').value = 'number';
    document.getElementById('w-type').dispatchEvent(new Event('change'));
    document.getElementById('w-title').value = 'Water Temperature';
    document.getElementById('w-topic').value = 'hydro/telemetry';
    document.getElementById('w-path').value = 'waterTemp';
    document.getElementById('w-unit').value = '\\u00b0C';
    document.getElementById('w-min').value = '0';
    document.getElementById('w-max').value = '40';
    document.getElementById('widget-form').dispatchEvent(new Event('submit', {cancelable:true, bubbles:true}));
    return true;
  })()`);
  await sleep(500);
  const numForced = await evaluate(`(function(){
    var cards = document.querySelectorAll('.widget-card');
    for (var i=0;i<cards.length;i++){
      if (cards[i].querySelector('.widget-title').textContent === 'Water Temperature'){
        var card = cards[i];
        window.Widgets.updateWidget(card, {
          type:'number', title:'Water Temperature', unit:'\\u00b0C', decimals:1, min:0, max:40,
          color:'#2DD4BF', zones:{ warn:26, crit:30, warnLow:18, critLow:15 },
          lastValue:14, lastSeen:Date.now(), state:'ok'
        });
        return {
          text: card.querySelector('.num-value').textContent,
          color: card.querySelector('.num-value').style.color,
          alarm: card.querySelector('.w-number').classList.contains('is-alarm')
        };
      }
    }
    return null;
  })()`);
  checkColor("number di bawah critLow -> merah", numForced.value && numForced.value.color, "#F87171");
  check("number di bawah critLow -> state alarm", numForced.value && numForced.value.alarm, true);
  await sleep(700);
  await shot("shot-number-low.png");

  // --- 9. Migrasi: localStorage versi lama (tanpa zona bawah) ---
  await evaluate(`(function(){
    localStorage.setItem('fap_widgets', JSON.stringify([
      { id:'old1', type:'gauge', title:'Air Temperature', topic:'hydro/telemetry', path:'temperature',
        unit:'\\u00b0C', decimals:1, min:0, max:50, zones:{ warn:30, crit:40 }, color:'#2DD4BF', staleMs:30000 },
      { id:'old2', type:'number', title:'TDS', topic:'hydro/telemetry', path:'tds',
        unit:'ppm', decimals:0, min:0, max:2000, zones:null, color:'#38BDF8', staleMs:30000 }
    ]));
    localStorage.removeItem('fap_settings');
    return true;
  })()`);
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(2200);
  const migratedUi = await evaluate(`(function(){
    var list = JSON.parse(localStorage.getItem('fap_widgets'));
    var out = {};
    for (var i=0;i<list.length;i++){
      if (list[i].path === 'temperature' || list[i].path === 'tds') out[list[i].path] = list[i].zones;
    }
    return out;
  })()`);
  check("migrasi widget lama -> batas bawah terisi", migratedUi.value, {
    temperature: { warn: 30, crit: 40, warnLow: 18, critLow: 12 },
    tds: { warn: 1200, crit: 1500, warnLow: 500, critLow: 300 },
  });
  const bandsAfter = await evaluate(`(function(){
    var cards = document.querySelectorAll('.widget-card');
    var n = [];
    for (var i=0;i<cards.length;i++){
      var b = cards[i].querySelector('.gauge-zones');
      if (b) n.push(b.childElementCount);
    }
    return n;
  })()`);
  console.log("  pita zona setelah migrasi: " + JSON.stringify(bandsAfter.value));
  check("gauge lama punya 4 pita", bandsAfter.value[0], 4);
  await shot("shot-migrated.png");

  // --- 10. Zona yang dihapus user tidak kembali setelah reload ---
  // fap_settings sengaja TIDAK dihapus: flag lowerZonesAdded harus tetap menyala.
  await evaluate(`(function(){
    var list = JSON.parse(localStorage.getItem('fap_widgets'));
    for (var i=0;i<list.length;i++) if (list[i].path === 'temperature') list[i].zones = null;
    localStorage.setItem('fap_widgets', JSON.stringify(list));
    return true;
  })()`);
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(2200);
  const afterDeleteReload = await evaluate(`(function(){
    var list = JSON.parse(localStorage.getItem('fap_widgets'));
    for (var i=0;i<list.length;i++) if (list[i].path === 'temperature') return list[i].zones;
    return 'not-found';
  })()`);
  check("zona dihapus tetap hilang setelah reload", afterDeleteReload.value, null);

  // --- 11. HTML basi (cache lama) + JS baru: tidak boleh melempar error ---
  const newHtml = fs.readFileSync(__dirname + "\\..\\index.html", "utf8");
  const staleHtml = newHtml.replace(
    /\s*<div class="field">\s*<label for="w-critlow">[\s\S]*?<\/div>\s*<div class="field">\s*<label for="w-warnlow">[\s\S]*?<\/div>/,
    ""
  );
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/dashboard-faperta/web/", requestStage: "Request" }] });
  const staleErrors = [];
  const onPaused = async (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method !== "Fetch.requestPaused") return;
    try {
      await send("Fetch.fulfillRequest", {
        requestId: msg.params.requestId,
        responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
        body: Buffer.from(staleHtml, "utf8").toString("base64"),
      });
    } catch (e) { /* ignore */ }
  };
  ws.addEventListener("message", onPaused);
  exceptions.length = 0;
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(2200);
  check("HTML basi: field baru memang hilang", (await evaluate("!!document.getElementById('w-warnlow')")).value, false);
  await evaluate(`(function(){
    document.querySelector('.widget-card [data-act="edit"]').click();
    return true;
  })()`);
  await sleep(500);
  check("HTML basi: editor tetap terbuka", (await evaluate("!document.getElementById('editor-modal').hidden")).value, true);
  const bannerText = await evaluate(`(function(){
    var b = document.querySelector('.stale-banner');
    return b ? b.textContent : null;
  })()`);
  check("HTML basi: banner muncul", typeof bannerText.value, "string");
  console.log("  banner: " + bannerText.value);
  staleErrors.push.apply(staleErrors, exceptions);
  check("HTML basi: tidak ada exception", staleErrors.length, 0);
  staleErrors.forEach((e) => console.log("  ! " + e.split("\n")[0]));
  await send("Fetch.disable");
  ws.removeEventListener("message", onPaused);

  console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
  ws.close();
  edge.kill();
  process.exit(fails === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
