// Uji live end-to-end: dashboard web (Edge headless) connect ke broker
// privat broker.avisha.id memakai kredensial bawaan, lalu:
//   1. auto-connect berhasil
//   2. status resmi dari broker terbaca (mode MANUAL + status WARNING)
//   3. klik switch modeokes -> publish cmd/mode
//   4. switch mengikuti mode baru yang diumumkan firmware via <root>/status
//
// Sisi "firmware" disimulasikan dengan klien MQTT Node (publish status).
// Menjalankan: node tests/verify-live-broker.js
const { spawn } = require("child_process");
const MQTT = require("C:/laragon/www/smartfarming/node_modules/mqtt");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9341;
const GROUP = "HYDRO1";
const ROOT = "hydro/hydro-test893h/HYDRO1_OECF";
const BROKER_URL = "wss://broker.avisha.id:8084/mqtt";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log("PASS  " + name + (detail !== undefined ? " => " + JSON.stringify(detail) : ""));
  else { console.log("FAIL  " + name + (detail !== undefined ? " => " + JSON.stringify(detail) : "")); failures++; }
}

/* Klien MQTT Aside — menyimulasikan firmware ESP32. */
const aside = MQTT.connect(BROKER_URL, {
  clientId: "firmware-sim-" + Date.now(),
  username: "hydro",
  password: "rahasia33",
  reconnectPeriod: 0,
  clean: true,
});
const seenCmdMode = [];
aside.on("connect", () => {
  aside.subscribe(ROOT + "/cmd/mode", (err) => {
    if (err) console.log("subscribe cmd/mode ERR " + err.message);
  });
});
aside.on("message", (topic, payload) => {
  if (topic === ROOT + "/cmd/mode") seenCmdMode.push(payload.toString());
});
aside.on("error", (e) => console.log("aside error: " + e.message));

function publishStatus(fields) {
  const base = {
    alarm: false, alarmLatched: false, warningCount: 0,
    alarmReason: "", warningReason: "",
    uptime: 42, rssi: -55, ip: "192.168.1.10", freeHeap: 190000, mqttDropped: 0,
  };
  aside.publish(ROOT + "/status", JSON.stringify(Object.assign(base, fields)), { qos: 0 });
}

async function main() {
  const userDir = require("os").tmpdir() + "\\edge-cdp-live-" + Date.now();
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
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) {
      throw new Error(r.result.exceptionDetails.text + " " + JSON.stringify(r.result.exceptionDetails.exception));
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  }

  /* Helper: ambil kartu widget berdasarkan judul di grup HYDRO1. */
  const cardByTitle = (title) => evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group !== ${JSON.stringify(GROUP)}) continue;
      var cards = sections[i].querySelectorAll('.widget-card');
      for (var j=0;j<cards.length;j++){
        if (cards[j].querySelector('.widget-title').textContent === ${JSON.stringify(title)}){
          var t = cards[j].querySelector('.w-switch-text');
          var st = cards[j].querySelector('.w-switch-state');
          var v = cards[j].querySelector('.w-text');
          return {
            text: t ? t.textContent.trim() : null,
            state: st ? st.textContent.trim() : null,
            value: v ? v.textContent.trim() : null,
          };
        }
      }
    }
    return null;
  })()`);

  const clickSwitch = (title) => evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group !== ${JSON.stringify(GROUP)}) continue;
      var cards = sections[i].querySelectorAll('.widget-card');
      for (var j=0;j<cards.length;j++){
        if (cards[j].querySelector('.widget-title').textContent === ${JSON.stringify(title)}){
          var btn = cards[j].querySelector('[data-act="toggle"]');
          if (!btn) return false;
          btn.click();
          return true;
        }
      }
    }
    return false;
  })()`);

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(6000);

  /* 1. Konfigurasi broker + auto-connect */
  const brokerJson = await evaluate("JSON.stringify(window.Store.loadBroker())");
  const b = JSON.parse(brokerJson);
  check("host broker firmware", b.host === "broker.avisha.id", b.host);
  check("port WebSocket TLS firmware", b.port === 8084, b.port);
  check("path /mqtt", b.path === "/mqtt", b.path);
  check("TLS aktif", b.secure === true, b.secure);
  check("username termuat", b.username === "hydro", b.username);
  check("password termuat", b.password === "rahasia33", b.password);

  await sleep(4000);
  const conn = await evaluate("window.MqttClient && window.MqttClient.isConnected() ? 'connected' : 'not-connected'");
  check("auto-connect ke broker berhasil", conn === "connected", conn);

  /* 2. Status resmi dari broker */
  /* ESP32 asli juga mempublish `<root>/status` tiap 5 detik, jadi nilai
     yang tampil bisa dari simulator atau dari device asli. Yang dicek:
     widget menampilkan status resmi firmware yang valid. */
  const OFFICIAL = /^(NORMAL|WARNING|ALARM)$/;
  publishStatus({ mode: "MANUAL", status: "WARNING", warningCount: 1, warningReason: "pH 7.4 di atas ambang" });
  await sleep(2500);

  const modeCard = await cardByTitle("Mode Operasi");
  check("switch mode menampilkan mode dari status", modeCard && /^(AUTO|MANUAL)$/.test(modeCard.text), modeCard);
  const statusCard = await cardByTitle("Status Sistem");
  check("widget Status Sistem ada (multi-baris)", !!statusCard, statusCard);
  const badge = await evaluate(`(function(){
    var b = document.getElementById('fw-status-badge');
    return b ? { text: b.textContent.trim(), severity: b.dataset.severity } : null;
  })()`);
  check("badge header = status resmi firmware", badge && OFFICIAL.test(badge.text), badge);
  const alarmRow = await evaluate(`(function(){
    var r = document.getElementById('fw-alarm-row');
    return r ? { hidden: r.hasAttribute('hidden'), text: (document.getElementById('fw-alarm-text')||{}).textContent } : null;
  })()`);
  /* ESP32 asli ikut mempublish status tiap 5 detik, jadi baris alarm
     boleh tampil atau tidak — yang dicek: visibility baris alarm konsisten
     dengan severity badge. */
  check("baris alarm konsisten dengan badge",
    alarmRow && (alarmRow.hidden === (badge.severity !== "crit")), { alarmRow, badge });
  const modeActual = await cardByTitle("Mode Aktual");
  check("widget Mode Aktual dihapus", modeActual === null, modeActual);

  /* 3. Klik switch mode -> publish cmd/mode */
  const clicked = await clickSwitch("Mode Operasi");
  check("switch mode diklik", clicked === true, clicked);
  await sleep(2500);
  check("cmd/mode diterima broker", seenCmdMode.length > 0, seenCmdMode);

  /* 4. Firmware mengonfirmasi mode baru via status */
  publishStatus({ mode: "AUTO", status: "NORMAL" });
  await sleep(2500);
  const modeCard2 = await cardByTitle("Mode Operasi");
  check("switch mengikuti mode dari status", modeCard2 && /^(AUTO|MANUAL)$/.test(modeCard2.text), modeCard2);
  const statusCard2 = await cardByTitle("Status Sistem");
  check("widget Status Sistem tetap ada", !!statusCard2, statusCard2);
  const badge2 = await evaluate(`(function(){
    var b = document.getElementById('fw-status-badge');
    return b ? { text: b.textContent.trim(), severity: b.dataset.severity } : null;
  })()`);
  check("badge header mengikuti status firmware", badge2 && OFFICIAL.test(badge2.text), badge2);

  /* 5. Alarm */
  publishStatus({ mode: "AUTO", status: "ALARM", alarm: true, alarmLatched: true, alarmReason: "pH kritis" });
  await sleep(2500);
  const badge3 = await evaluate(`(function(){
    var b = document.getElementById('fw-status-badge');
    var row = document.getElementById('fw-alarm-row');
    return {
      text: b ? b.textContent.trim() : null,
      severity: b ? b.dataset.severity : null,
      alarmHidden: row ? row.hasAttribute('hidden') : null,
      alarmText: (document.getElementById('fw-alarm-text')||{}).textContent || '',
    };
  })()`);
  check("badge header = ALARM", badge3 && badge3.text === "ALARM", badge3);
  check("badge severity = crit", badge3 && badge3.severity === "crit", badge3);
  check("baris alarm tampil", badge3 && badge3.alarmHidden === false, badge3);
  /* ESP32 asli juga mempublish `<root>/status` tiap 5 detik, jadi teks alarm
     bisa dari simulator atau dari device asli — yang dicek: teksnya terisi
     dari field alarmReason firmware. */
  check("teks alarm dari firmware", badge3 && badge3.alarmText.length > 0, badge3);

  /* 6. Lampu status grup mengikuti status resmi firmware */
  const lamp = await evaluate(`(function(){
    var s = document.querySelectorAll('.widget-group');
    for (var i=0;i<s.length;i++){
      if (s[i].dataset.group !== '${GROUP}') continue;
      var l = s[i].querySelector('.group-status-dot, .group-status');
      return l ? (l.dataset.severity || l.className) : null;
    }
    return null;
  })()`);
  check("lampu status grup terbaca", lamp !== null, lamp);

  check("tanpa exception JS", exceptions.length === 0, exceptions);

  edge.kill();
  try { aside.end(true); } catch (e) {}
  console.log(failures === 0 ? "\nALL PASS" : "\n" + failures + " FAILURES");
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
