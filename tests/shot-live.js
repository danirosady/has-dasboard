// Ambil screenshot dashboard live dengan broker.avisha.id + status ALARM,
// lalu simpan sebagai tests/shot-live.png untuk review visual.
const { spawn } = require("child_process");
const fs = require("fs");
const MQTT = require("C:/laragon/www/smartfarming/node_modules/mqtt");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9347;
const ROOT = "hydro/hydro-test893h/HYDRO1_OECF";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const aside = MQTT.connect("wss://broker.avisha.id:8084/mqtt", {
  clientId: "shot-" + Date.now(),
  username: "hydro",
  password: "rahasia33",
  reconnectPeriod: 0,
  clean: true,
});

async function main() {
  const userDir = require("os").tmpdir() + "\\edge-cdp-shot-" + Date.now();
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
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  await new Promise((r) => ws.addEventListener("open", r));

  function send(method, params) {
    return new Promise((resolve) => {
      const mid = ++id;
      pending.set(mid, resolve);
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
    });
  }

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(7000);

  aside.publish(ROOT + "/status", JSON.stringify({
    mode: "MANUAL", status: "ALARM", alarm: true, alarmLatched: true,
    warningCount: 2, alarmReason: "pH kritis 8.4", warningReason: "TDS 1320 di atas ambang",
    uptime: 3600, rssi: -58, ip: "192.168.1.10", freeHeap: 190000, mqttDropped: 0,
  }), { qos: 0 });
  aside.publish(ROOT + "/telemetry", JSON.stringify({
    ph: 8.4, tds: 1320, temperature: 26.5, waterLevel: 72,
    pumpNutrientA: "false", pumpNutrientB: "false", pumpPhUp: "false", pumpPhDown: "false",
    pumpOrigin: { pumpNutrientA: { origin: "AUTO", reason: "TDS 380 dalam rentang" } },
    waterLevelCM: 12.4, phValid: "true", tdsValid: "true", tempValid: "true", uptime: 3600,
  }), { qos: 0 });
  aside.publish(ROOT + "/availability", "online", { qos: 0, retain: true });

  await sleep(4000);

  const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  fs.writeFileSync(__dirname + "/shot-live.png", Buffer.from(shot.result.data, "base64"));
  console.log("tersimpan: " + __dirname + "/shot-live.png");

  edge.kill();
  try { aside.end(true); } catch (e) {}
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
