// Verifikasi dashboard menampilkan nilai dari SETIAP topik yang dipublish
// firmware: telemetry (JSON), status (JSON), availability (teks),
// pump/<id>/state (teks ON/OFF).
// Jalankan: node --experimental-websocket tests/verify-live-values.js
const { spawn } = require("child_process");
const MQTT = require("C:/laragon/www/smartfarming/node_modules/mqtt");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9353;
const ROOT = "hydro/hydro-test893h/HYDRO1_OECF";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log("PASS  " + name + (detail !== undefined ? " => " + JSON.stringify(detail) : ""));
  else { console.log("FAIL  " + name + (detail !== undefined ? " => " + JSON.stringify(detail) : "")); failures++; }
}

const aside = MQTT.connect("wss://broker.avisha.id:8084/mqtt", {
  clientId: "vsim-" + Date.now(),
  username: "hydro",
  password: "rahasia33",
  reconnectPeriod: 0,
  clean: true,
});
aside.on("error", (e) => console.log("aside error: " + e.message));

async function main() {
  const userDir = require("os").tmpdir() + "\\edge-cdp-vsim-" + Date.now();
  const edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-port=" + PORT, "--user-data-dir=" + userDir,
    "--window-size=1500,1800", "about:blank",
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
    if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  }

  const cardValue = (title) => evaluate(`(function(){
    var cards = document.querySelectorAll('.widget-card');
    for (var i=0;i<cards.length;i++){
      var t = cards[i].querySelector('.widget-title');
      if (t && t.textContent === ${JSON.stringify(title)}){
        var v = cards[i].querySelector('.w-number, .w-text, .gauge-readout, .tank-readout, .w-switch-text');
        return v ? v.textContent.trim() : null;
      }
    }
    return null;
  })()`);

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(6000);

  /* Publish semua topik yang dipublish firmware. */
  const telemetry = {
    ph: 6.25, tds: 860, temperature: 26.5, waterLevel: 72,
    pumpNutrientA: "true", pumpNutrientB: "false", pumpPhUp: "false", pumpPhDown: "false",
    pumpOrigin: {
      pumpNutrientA: { origin: "AUTO", reason: "TDS 380 dalam rentang" },
      pumpNutrientB: { origin: "AUTO", reason: "TDS 380 dalam rentang" },
      pumpPhUp: { origin: "AUTO", reason: "pH 6.20 dalam rentang" },
      pumpPhDown: { origin: "AUTO", reason: "pH 6.20 dalam rentang" },
    },
    waterLevelCM: 12.4, phValid: "true", tdsValid: "true", tempValid: "true", uptime: 3600,
  };
  const status = {
    mode: "MANUAL", status: "WARNING", alarm: false, alarmLatched: false,
    warningCount: 1, alarmReason: "", warningReason: "TDS 1320 di atas ambang",
    uptime: 3600, rssi: -58, ip: "192.168.1.10", ssid: "HydroSim-2G",
    freeHeap: 190000, mqttDropped: 0,
  };
  aside.publish(ROOT + "/telemetry", JSON.stringify(telemetry), { qos: 0 });
  aside.publish(ROOT + "/status", JSON.stringify(status), { qos: 0 });
  aside.publish(ROOT + "/availability", "online", { qos: 0, retain: true });
  aside.publish(ROOT + "/pump/nutrient_a/state", "ON", { qos: 0, retain: true });
  aside.publish(ROOT + "/pump/nutrient_b/state", "OFF", { qos: 0, retain: true });
  aside.publish(ROOT + "/pump/ph_up/state", "OFF", { qos: 0, retain: true });
  aside.publish(ROOT + "/pump/ph_down/state", "OFF", { qos: 0, retain: true });
  await sleep(4000);

  /* ESP32 nyata juga memublish `<root>/status` tiap 5 detik, jadi payload
     yang dipakai dashboard adalah yang terakhir diterima — bisa dari
     simulator di atas, bisa dari device asli. Yang dicek di sini adalah
     dashboard menampilkan nilai yang valid (bukan placeholder "--"),
     apa pun sumbernya. */
  const isValue = (v) => v !== null && v !== "--" && v !== "" && v !== "—";
  const expectNumeric = async (title, pattern) => {
    const v = await cardValue(title);
    check(title + " menampilkan nilai", isValue(v) && pattern.test(v), v);
    return v;
  };

  /* Widget "Status Sistem" sekarang multi-baris: uptime / sinyal / koneksi / ssid. */
  const systemRow = (row) => evaluate(`(function(){
    var cards = document.querySelectorAll('.widget-card');
    for (var i=0;i<cards.length;i++){
      var t = cards[i].querySelector('.widget-title');
      if (t && t.textContent === 'Status Sistem'){
        var line = cards[i].querySelector('.system-row[data-row=${JSON.stringify(row)}] strong');
        return line ? line.textContent.trim() : null;
      }
    }
    return null;
  })()`);

  const headerBadge = () => evaluate(`(function(){
    var b = document.getElementById('fw-status-badge');
    return b ? b.textContent.trim() : null;
  })()`);

  await expectNumeric("pH Level", /^[\d.]+/);
  await expectNumeric("TDS", /^\d+/);
  await expectNumeric("Temperature", /^-?[\d.]+/);
  await expectNumeric("Level Air Tangki", /^\d+/);
  await expectNumeric("Pompa Dosing Nutrisi A", /^(ON|OFF)$/);
  await expectNumeric("Pompa Dosing Nutrisi B", /^(ON|OFF)$/);
  await expectNumeric("Pompa Dosing pH Up", /^(ON|OFF)$/);
  await expectNumeric("Pompa Dosing pH Down", /^(ON|OFF)$/);
  await expectNumeric("Mode Operasi", /^(AUTO|MANUAL)$/);

  const uptime = await systemRow("uptime");
  check("Status Sistem > Uptime tampil", isValue(uptime) && /^\d{2}:\d{2}:\d{2}/.test(uptime), uptime);
  const rssi = await systemRow("rssi");
  check("Status Sistem > Sinyal WiFi tampil", isValue(rssi) && /dBm/.test(rssi), rssi);
  const conn = await systemRow("conn");
  check("Status Sistem > Koneksi tampil", isValue(conn) && /^(ONLINE|OFFLINE)$/.test(conn), conn);
  const ssid = await systemRow("ssid");
  check("Status Sistem > SSID tampil", isValue(ssid) && ssid !== "--", ssid);

  const badge = await headerBadge();
  check("badge status header resmi", isValue(badge) && /^(NORMAL|WARNING|ALARM)$/.test(badge), badge);
  check("tanpa exception JS", exceptions.length === 0, exceptions);

  edge.kill();
  try { aside.end(true); } catch (e) {}
  console.log(failures === 0 ? "\nALL PASS" : "\n" + failures + " FAILURES");
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
