// Uji kontrak MQTT end-to-end lewat broker Mosquitto lokal (WebSocket 9001).
// Sisi "firmware" disimulasikan dengan mosquitto_pub; sisi dashboard
// adalah halaman web sungguhan yang terhubung ke broker.
//
// Kontrak mengikuti firmware ESP32:
//   root   : hydro/hydro-test893h/HYDRO1_OECF
//   status : {mode,status,alarm,...}  -> NORMAL / WARNING / ALARM
//   mode   : cmd/mode  dengan payload polos AUTO / MANUAL
//
// Menjalankan: node tests/verify-broker-contract.js
const fs = require("fs");
const path = require("path");
const { spawn, execFileSync } = require("child_process");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const MOSQ = "C:\\Program Files\\mosquitto";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9337;
const HOST = "127.0.0.1";
const BROKER_PORT = "1883";

const GROUP = "HYDRO1";
const ROOT = "hydro/hydro-test893h/HYDRO1_OECF";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pub(topic, payload, retain) {
  const args = ["-h", HOST, "-p", BROKER_PORT, "-t", topic, "-m", payload];
  if (retain) args.push("-r");
  execFileSync(path.join(MOSQ, "mosquitto_pub.exe"), args, { stdio: "ignore" });
}

/* Bersihkan sisa retain dari uji sebelumnya supaya hasil deterministik. */
function clearRetained(topics) {
  topics.forEach((t) => {
    try {
      execFileSync(path.join(MOSQ, "mosquitto_pub.exe"),
        ["-h", HOST, "-p", BROKER_PORT, "-t", t, "-m", "", "-r"],
        { stdio: "ignore" });
    } catch (e) { /* abaikan */ }
  });
}

async function main() {
  const userDir = require("os").tmpdir() + "\\edge-cdp-broker-" + Date.now();
  const edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-port=" + PORT, "--user-data-dir=" + userDir,
    "--window-size=1500,1600", "about:blank",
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

  clearRetained([
    ROOT + "/availability",
    ROOT + "/pump/nutrient_a/state",
    ROOT + "/pump/nutrient_b/state",
    ROOT + "/pump/ph_up/state",
    ROOT + "/pump/ph_down/state",
  ]);

  /* --- 1. Hubungkan dashboard ke broker lewat UI (WebSocket 9001) ---
     Lewat UI, bukan window.MqttClient.connect langsung: handler status
     milik app (onMqttStatus) yang memanggil syncSubscriptions().
     Dashboard auto-connect ke broker firmware saat halaman dibuka, jadi
     tombol "Hubungkan" sedang disabled — putuskan dulu, baru isi form
     dan klik lagi supaya really wechsel ke broker lokal uji. */
  await evaluate(`(function(){
    window.Store.saveBroker({
      preset: 'local', host: 'localhost', port: 9001, path: '/mqtt',
      clientId: 'verify-broker', username: '', password: '', secure: false,
    });
    document.getElementById('b-disconnect').click();
    return true;
  })()`);
  await sleep(600);
  const conn = await evaluate(`(function(){
    document.getElementById('b-host').value = 'localhost';
    document.getElementById('b-port').value = '9001';
    document.getElementById('b-path').value = '/mqtt';
    document.getElementById('b-clientid').value = 'verify-broker';
    // Form broker terisi kredensial broker firmware; mosquitto lokal
    // menolak username/password asing, jadi dikosongkan juga.
    document.getElementById('b-username').value = '';
    document.getElementById('b-password').value = '';
    // Broker firmware memakai TLS; mosquitto lokal di 9001 WebSocket biasa.
    document.getElementById('b-secure').checked = false;
    document.getElementById('b-connect').click();
    return true;
  })()`);
  check("koneksi broker dicoba", conn.value, true);
  await sleep(3000);
  const state = await evaluate("document.querySelector('#conn-pill').dataset.state");
  check("dashboard terhubung ke broker", state.value, "connected");
  const hint = await evaluate("document.getElementById('b-hint').textContent");
  check("dashboard terhubung ke broker lokal uji", /localhost:9001/.test(hint.value || ""), true);
  const subs = await evaluate("window.MqttClient.currentTopics()");
  console.log("  subscribe: " + JSON.stringify(subs.value));
  check("dashboard subscribe telemetry firmware",
    (subs.value || []).indexOf(ROOT + "/telemetry") > -1, true);
  check("dashboard subscribe status firmware",
    (subs.value || []).indexOf(ROOT + "/status") > -1, true);
  check("dashboard subscribe balasan event/cmd",
    (subs.value || []).indexOf(ROOT + "/event/cmd") > -1, true);
  ["nutrient_a", "nutrient_b", "ph_up", "ph_down"].forEach(function (id) {
    check("dashboard subscribe state pompa " + id,
      (subs.value || []).indexOf(ROOT + "/pump/" + id + "/state") > -1, true);
  });

  /* --- 2. Firmware publish telemetry (dengan pumpOrigin) --- */
  const telemetry = JSON.stringify({
    ph: 6.42, tds: 880, temperature: 27.3, waterLevel: 74,
    pumpNutrientA: "true", pumpNutrientB: "false",
    pumpPhUp: "false", pumpPhDown: "false",
    pumpOrigin: {
      pumpNutrientA: { origin: "AUTO", reason: "TDS 380 dalam rentang" },
      pumpNutrientB: { origin: "AUTO", reason: "TDS 380 dalam rentang" },
      pumpPhUp: { origin: "NONE", reason: "" },
      pumpPhDown: { origin: "NONE", reason: "" },
    },
    waterLevelCM: 18.4, phValid: "true", tdsValid: "true", tempValid: "true", uptime: 4210,
  });
  pub(ROOT + "/telemetry", telemetry);
  await sleep(1200);

  const vals = await evaluate(`(function(){
    var out = {};
    var sections = document.querySelectorAll('.widget-group');
    var cards = [];
    for (var s=0;s<sections.length;s++){
      if (sections[s].dataset.group !== '${GROUP}') continue;
      cards = sections[s].querySelectorAll('.widget-card');
    }
    for (var i=0;i<cards.length;i++){
      var t = cards[i].querySelector('.widget-title').textContent;
      if (t === 'pH Level' || t === 'TDS' || t === 'Temperature' || t === 'Level Air Tangki'){
        var g = cards[i].querySelector('.gauge-readout') || cards[i].querySelector('.w-text');
        if (g) out[t] = g.textContent.trim();
      }
    }
    return out;
  })()`);
  console.log("  " + JSON.stringify(vals.value));
  check("pH dari telemetry", vals.value["pH Level"], "6.42");
  check("TDS dari telemetry", vals.value["TDS"], "880");
  check("suhu dari telemetry", vals.value["Temperature"], "27.3");

  /* --- 3. Origin & reason tampil di switch pompa --- */
  const sw = await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    var cards = [];
    for (var s=0;s<sections.length;s++){
      if (sections[s].dataset.group !== '${GROUP}') continue;
      cards = sections[s].querySelectorAll('.widget-card');
    }
    for (var i=0;i<cards.length;i++){
      if (cards[i].querySelector('.widget-title').textContent === 'Pompa Dosing Nutrisi A'){
        return {
          text: cards[i].querySelector('.w-switch-text').textContent.trim(),
          state: cards[i].querySelector('.w-switch-state').textContent.trim(),
          reason: cards[i].querySelector('.w-switch-reason').textContent.trim(),
        };
      }
    }
    return null;
  })()`);
  console.log("  " + JSON.stringify(sw.value));
  check("switch pompa ON dari telemetry", sw.value.text, "ON");
  check("baris state menampilkan origin AUTO", sw.value.state, "State: ON · AUTO");
  check("baris reason menampilkan alasan", sw.value.reason, "TDS 380 dalam rentang");

  /* --- 3b. Origin NONE: state tanpa suffix, reason "—" --- */
  const swNone = await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    var cards = [];
    for (var s=0;s<sections.length;s++){
      if (sections[s].dataset.group !== '${GROUP}') continue;
      cards = sections[s].querySelectorAll('.widget-card');
    }
    for (var i=0;i<cards.length;i++){
      if (cards[i].querySelector('.widget-title').textContent === 'Pompa Dosing pH Up'){
        return {
          state: cards[i].querySelector('.w-switch-state').textContent.trim(),
          reason: cards[i].querySelector('.w-switch-reason').textContent.trim(),
        };
      }
    }
    return null;
  })()`);
  console.log("  " + JSON.stringify(swNone.value));
  check("origin NONE: state tanpa suffix", swNone.value.state, "State: OFF");
  check("origin NONE: reason tampil '—'", swNone.value.reason, "—");

  /* --- 3c. Topic state pompa firmware (`<root>/pump/<id>/state`) ---
     Payload polos "ON"/"OFF" (retained) — sumber status switch pompa
     yang sebenarnya dipublish ESP32. */
  const pumpStateOf = async (title) => {
    const v = await evaluate(`(function(){
      var sections = document.querySelectorAll('.widget-group');
      var cards = [];
      for (var s=0;s<sections.length;s++){
        if (sections[s].dataset.group !== '${GROUP}') continue;
        cards = sections[s].querySelectorAll('.widget-card');
      }
      for (var i=0;i<cards.length;i++){
        if (cards[i].querySelector('.widget-title').textContent === '${title}'){
          return {
            text: cards[i].querySelector('.w-switch-text').textContent.trim(),
            state: cards[i].querySelector('.w-switch-state').textContent.trim(),
          };
        }
      }
      return null;
    })()`);
    return v.value;
  };

  pub(ROOT + "/pump/nutrient_a/state", "OFF", true);
  await sleep(900);
  check("state pompa OFF dari topic pump/*/state", (await pumpStateOf("Pompa Dosing Nutrisi A")).text, "OFF");

  pub(ROOT + "/pump/ph_up/state", "ON", true);
  await sleep(900);
  check("state pompa ON dari topic pump/*/state", (await pumpStateOf("Pompa Dosing pH Up")).text, "ON");

  /* --- 4. Firmware publish status ---
     Status resmi (NORMAL/WARNING/ALARM) tampil di header, bukan di widget.
     Widget "Status Sistem" hanya memuat uptime/sinyal/koneksi/SSID. */
  pub(ROOT + "/status", JSON.stringify({
    mode: "MANUAL", status: "NORMAL", alarm: false, alarmLatched: false,
    warningCount: 0, alarmReason: "", warningReason: "", uptime: 4215, rssi: -57,
    ip: "192.168.1.50", ssid: "HydroLab-2G", freeHeap: 210000, mqttDropped: 0,
  }));
  await sleep(1000);
  const statusVals = await evaluate(`(function(){
    var out = {};
    var badge = document.getElementById('fw-status-badge');
    out.badge = badge ? badge.textContent.trim() : null;
    out.severity = badge ? badge.dataset.severity : null;
    var sections = document.querySelectorAll('.widget-group');
    var cards = [];
    for (var s=0;s<sections.length;s++){
      if (sections[s].dataset.group !== '${GROUP}') continue;
      cards = sections[s].querySelectorAll('.widget-card');
    }
    for (var i=0;i<cards.length;i++){
      var title = cards[i].querySelector('.widget-title').textContent;
      if (title !== 'Status Sistem') continue;
      out.hasStatusSystem = true;
      ['uptime','rssi','conn','ssid'].forEach(function(row){
        var line = cards[i].querySelector('.system-row[data-row="'+row+'"] strong');
        out[row] = line ? line.textContent.trim() : null;
      });
    }
    return out;
  })()`);
  console.log("  " + JSON.stringify(statusVals.value));
  check("badge header = NORMAL", statusVals.value.badge, "NORMAL");
  check("badge severity = ok", statusVals.value.severity, "ok");
  check("widget Status Sistem ada", statusVals.value.hasStatusSystem, true);
  check("Uptime dari status", statusVals.value.uptime, "01:10:15");
  check("RSSI dari status", /^-57 dBm/.test(statusVals.value.rssi || ""), true);
  check("SSID dari status", statusVals.value.ssid, "HydroLab-2G");

  /* --- 4b. Switch mode mengikuti field `mode` dari status --- */
  const modeSwitch = await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var s=0;s<sections.length;s++){
      if (sections[s].dataset.group !== '${GROUP}') continue;
      var cards = sections[s].querySelectorAll('.widget-card');
      for (var i=0;i<cards.length;i++){
        if (cards[i].querySelector('.widget-title').textContent === 'Mode Operasi'){
          return {
            text: cards[i].querySelector('.w-switch-text').textContent.trim(),
            state: cards[i].querySelector('.w-switch-state').textContent.trim(),
            on: cards[i].querySelector('.w-switch').classList.contains('is-on'),
          };
        }
      }
    }
    return null;
  })()`);
  console.log("  " + JSON.stringify(modeSwitch.value));
  check("switch mode menampilkan MANUAL", modeSwitch.value.text, "MANUAL");
  check("switch mode aktif", modeSwitch.value.on, true);
  check("baris state switch mode", modeSwitch.value.state, "State: MANUAL");

  /* --- 4c. Lampu status grup mengikuti NORMAL / WARNING / ALARM --- */
  const lamp = async (expected) => {
    const v = await evaluate(`(function(){
      var sections = document.querySelectorAll('.widget-group');
      for (var s=0;s<sections.length;s++){
        if (sections[s].dataset.group !== '${GROUP}') continue;
        var strip = sections[s].querySelector('.group-status');
        var active = [];
        strip.querySelectorAll('.lamp').forEach(function(l){
          if (l.dataset.active === 'true') active.push(l.dataset.lamp);
        });
        return active;
      }
      return null;
    })()`);
    check("lampu status grup = " + expected, v.value, [expected]);
  };
  await lamp("ok");

  pub(ROOT + "/status", JSON.stringify({
    mode: "AUTO", status: "WARNING", alarm: false, alarmLatched: false,
    warningCount: 2, alarmReason: "", warningReason: "TDS di batas atas",
    uptime: 4216, rssi: -57, ip: "192.168.1.50", freeHeap: 210000, mqttDropped: 0,
  }));
  await sleep(1000);
  await lamp("warn");

  pub(ROOT + "/status", JSON.stringify({
    mode: "AUTO", status: "ALARM", alarm: true, alarmLatched: true,
    warningCount: 3, alarmReason: "pH kritis", warningReason: "TDS di batas atas",
    uptime: 4217, rssi: -57, ip: "192.168.1.50", freeHeap: 210000, mqttDropped: 0,
  }));
  await sleep(1000);
  await lamp("crit");

  /* Kembalikan ke NORMAL/MANUAL untuk langkah berikutnya. */
  pub(ROOT + "/status", JSON.stringify({
    mode: "MANUAL", status: "NORMAL", alarm: false, alarmLatched: false,
    warningCount: 0, alarmReason: "", warningReason: "",
    uptime: 4218, rssi: -57, ip: "192.168.1.50", freeHeap: 210000, mqttDropped: 0,
  }));
  await sleep(1000);

  /* --- 5. Availability (retained) ---
     Koneksi kini jadi baris di dalam widget "Status Sistem". */
  pub(ROOT + "/availability", "online", true);
  await sleep(1000);
  const avail = await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    var cards = [];
    for (var s=0;s<sections.length;s++){
      if (sections[s].dataset.group !== '${GROUP}') continue;
      cards = sections[s].querySelectorAll('.widget-card');
    }
    for (var i=0;i<cards.length;i++){
      if (cards[i].querySelector('.widget-title').textContent !== 'Status Sistem') continue;
      var line = cards[i].querySelector('.system-row[data-row="conn"] strong');
      return line ? line.textContent.trim() : null;
    }
    return null;
  })()`);
  check("Koneksi dari availability", avail.value, "ONLINE");

  /* --- 6. Balasan perintah ditolak: toast + switch kembali OFF --- */
  const pubResult = await evaluate(`(function(){
    var widgets = window.Store.loadWidgets();
    var w = null;
    for (var i=0;i<widgets.length;i++){
      if (widgets[i].group === '${GROUP}' && widgets[i].path === 'pumpNutrientA') w = widgets[i];
    }
    if (!w) return false;
    return window.MqttClient.publish(w.pubTopic, 'ON');
  })()`);
  check("dashboard publish perintah ke cmd/pump/nutrient_a", pubResult.value, true);
  await sleep(800);

  // Firmware membalas dengan penolakan.
  pub(ROOT + "/event/cmd", JSON.stringify({
    target: "pump/nutrient_a", action: "ON", ok: false,
    reason: "Sistem dalam mode AUTO", ts: 4218,
  }));
  await sleep(1000);

  const afterAck = await evaluate(`(function(){
    var toasts = document.querySelectorAll('#toast-stack .toast');
    var list = [];
    for (var i=0;i<toasts.length;i++) list.push(toasts[i].textContent.trim());
    var sections = document.querySelectorAll('.widget-group');
    var state = null;
    for (var j=0;j<sections.length;j++){
      if (sections[j].dataset.group !== '${GROUP}') continue;
      var inner = sections[j].querySelectorAll('.widget-card');
      for (var k=0;k<inner.length;k++){
        if (inner[k].querySelector('.widget-title').textContent === 'Pompa Dosing Nutrisi A'){
          state = inner[k].querySelector('.w-switch-text').textContent.trim();
        }
      }
    }
    return { toasts: list, switchText: state };
  })()`);
  console.log("  " + JSON.stringify(afterAck.value));
  check("toast penolakan dari ack", (afterAck.value.toasts || []).some((t) => t.indexOf("Perintah ditolak") === 0), true);
  check("toast menyebut alasan firmware", (afterAck.value.toasts || []).some((t) => t.indexOf("Sistem dalam mode AUTO") > -1), true);
  check("switch kembali OFF setelah penolakan", afterAck.value.switchText, "OFF");

  /* --- 7. Mode operasi tidak diubah oleh penolakan --- */
  const modeNow = await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var s=0;s<sections.length;s++){
      if (sections[s].dataset.group !== '${GROUP}') continue;
      var cards = sections[s].querySelectorAll('.widget-card');
      for (var i=0;i<cards.length;i++){
        if (cards[i].querySelector('.widget-title').textContent === 'Mode Operasi'){
          return cards[i].querySelector('.w-switch-text').textContent.trim();
        }
      }
    }
    return null;
  })()`);
  check("mode operasi tetap (tidak diubah ack)", modeNow.value, "MANUAL");

  /* --- 8. Perintah mode diteruskan ke broker --- */
  const pubMode = await evaluate(`(function(){
    var widgets = window.Store.loadWidgets();
    var w = null;
    for (var i=0;i<widgets.length;i++){
      if (widgets[i].modeSwitch === true) w = widgets[i];
    }
    if (!w) return false;
    return window.MqttClient.publish(w.pubTopic, 'AUTO');
  })()`);
  check("dashboard publish perintah mode", pubMode.value, true);
  await sleep(800);

  /* Firmware membalas mode AUTO -> dashboard membaca dari status, bukan ack. */
  pub(ROOT + "/event/cmd", JSON.stringify({
    target: "mode", action: "AUTO", ok: true, reason: "", ts: 4219,
  }));
  await sleep(800);
  const modeAfterAck = await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var s=0;s<sections.length;s++){
      if (sections[s].dataset.group !== '${GROUP}') continue;
      var cards = sections[s].querySelectorAll('.widget-card');
      for (var i=0;i<cards.length;i++){
        if (cards[i].querySelector('.widget-title').textContent === 'Mode Operasi'){
          return cards[i].querySelector('.w-switch-text').textContent.trim();
        }
      }
    }
    return null;
  })()`);
  check("mode tidak berubah hanya dari ack", modeAfterAck.value, "MANUAL");

  /* Status baru dari firmware → switch berubah ke AUTO. */
  pub(ROOT + "/status", JSON.stringify({
    mode: "AUTO", status: "NORMAL", alarm: false, alarmLatched: false,
    warningCount: 0, alarmReason: "", warningReason: "",
    uptime: 4220, rssi: -57, ip: "192.168.1.50", freeHeap: 210000, mqttDropped: 0,
  }));
  await sleep(1000);
  const modeAfterStatus = await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var s=0;s<sections.length;s++){
      if (sections[s].dataset.group !== '${GROUP}') continue;
      var cards = sections[s].querySelectorAll('.widget-card');
      for (var i=0;i<cards.length;i++){
        if (cards[i].querySelector('.widget-title').textContent === 'Mode Operasi'){
          return {
            text: cards[i].querySelector('.w-switch-text').textContent.trim(),
            on: cards[i].querySelector('.w-switch').classList.contains('is-on'),
          };
        }
      }
    }
    return null;
  })()`);
  check("switch mode mengikuti status AUTO", modeAfterStatus.value.text, "AUTO");
  check("switch mode mati saat AUTO", modeAfterStatus.value.on, false);

  /* --- 9. Perintah clear alarm diteruskan ---
     Tombol Clear Alarm sekarang ada di header, bukan sebagai widget. */
  const pubClear = await evaluate(`(function(){
    var btn = document.getElementById('btn-clear-alarm');
    if (!btn) return 'no-button';
    btn.click();
    return 'clicked';
  })()`);
  check("tombol Clear Alarm ada di header", pubClear.value, "clicked");
  await sleep(800);

  const clearTopic = await evaluate(`(function(){
    var widgets = window.Store.loadWidgets();
    var found = false;
    for (var i=0;i<widgets.length;i++){
      if (widgets[i].title === 'Clear Alarm') found = true;
    }
    return found;
  })()`);
  check("Clear Alarm bukan widget kartu", clearTopic.value, false);

  check("tanpa exception", exceptions.length, 0);
  exceptions.forEach((e) => console.log("  ! " + e.split("\n")[0]));

  console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
  ws.close();
  edge.kill();
  process.exit(fails === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
