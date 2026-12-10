// Uji modal Broker: panel lama diganti modal, dibuka dari tombol pengaturan (gear).
// Menjalankan: node tests/verify-broker-modal.js
const fs = require("fs");
const { spawn } = require("child_process");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9352;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function main() {
  const userDir = require("os").tmpdir() + "\\edge-broker-modal";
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

  // --- 1. Panel broker lama hilang, replaced modal ---
  check("section broker-panel dihapus", (await evaluate("!!document.getElementById('broker-panel')")).value, false);
  check("modal broker ada", (await evaluate("!!document.getElementById('broker-modal')")).value, true);
  check("modal broker tersembunyi saat load", (await evaluate("document.getElementById('broker-modal').hidden")).value, true);

  // --- 2. Tombol pengaturan di pojok kanan atas header ---
  const gear = (await evaluate(`(function(){
    var btn = document.getElementById('btn-broker-settings');
    if (!btn) return null;
    var header = document.querySelector('.app-header');
    var rect = btn.getBoundingClientRect();
    var hrect = header.getBoundingClientRect();
    return {
      inHeader: header.contains(btn),
      diKanan: rect.left > hrect.left + hrect.width / 2,
      svgAda: !!btn.querySelector('svg'),
      tampil: rect.width > 0 && rect.height > 0
    };
  })()`)).value;
  check("tombol pengaturan di header", gear && gear.inHeader, true);
  check("tombol pengaturan di sisi kanan", gear && gear.diKanan, true);
  check("ikon gear ada", gear && gear.svgAda, true);
  check("tombol pengaturan terlihat", gear && gear.tampil, true);

  // --- 3. Klik tombol -> modal terbuka ---
  await evaluate("document.getElementById('btn-broker-settings').click(); true");
  await sleep(300);
  check("modal terbuka setelah klik gear", (await evaluate("!document.getElementById('broker-modal').hidden")).value, true);
  check("backdrop modal broker ada", (await evaluate("!!document.getElementById('broker-backdrop')")).value, true);
  const fields = (await evaluate(`(function(){
    var ids = ['b-preset','b-host','b-port','b-path','b-clientid','b-username','b-password','b-secure','b-connect','b-disconnect','b-hint'];
    var out = {};
    ids.forEach(function(id){ out[id] = !!document.getElementById(id); });
    return out;
  })()`)).value;
  const missing = Object.keys(fields).filter((k) => !fields[k]);
  check("semua field broker ada di modal", missing, []);
  await shot("shot-broker-modal.png");

  // --- 3b. Preset TLS tersedia dan menghasilkan wss:// ---
  const presetOpts = (await evaluate(`(function(){
    var sel = document.getElementById('b-preset');
    return Array.prototype.map.call(sel.options, function(o){ return o.value; });
  })()`)).value;
  check("preset firmware ada di dropdown", presetOpts.indexOf("firmware") >= 0, true);
  check("preset firmwareTls dihapus", presetOpts.indexOf("firmwareTls") < 0, true);
  const tlsPick = (await evaluate(`(function(){
    var sel = document.getElementById('b-preset');
    sel.value = 'firmware';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      host: document.getElementById('b-host').value,
      port: document.getElementById('b-port').value,
      path: document.getElementById('b-path').value,
      secure: document.getElementById('b-secure').checked,
      url: window.MqttClient.buildUrl({
        host: document.getElementById('b-host').value,
        port: Number(document.getElementById('b-port').value),
        path: document.getElementById('b-path').value,
        secure: document.getElementById('b-secure').checked
      })
    };
  })()`)).value;
  check("preset firmware -> host", tlsPick && tlsPick.host, "broker.avisha.id");
  check("preset firmware -> port", tlsPick && Number(tlsPick.port), 8084);
  check("preset firmware -> path", tlsPick && tlsPick.path, "/mqtt");
  check("preset firmware -> checkbox secure", tlsPick && tlsPick.secure, true);
  check("preset firmware -> url wss", tlsPick && tlsPick.url, "wss://broker.avisha.id:8084/mqtt");
  const localPick = (await evaluate(`(function(){
    var sel = document.getElementById('b-preset');
    sel.value = 'local';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      secure: document.getElementById('b-secure').checked,
      url: window.MqttClient.buildUrl({
        host: document.getElementById('b-host').value,
        port: Number(document.getElementById('b-port').value),
        path: document.getElementById('b-path').value,
        secure: document.getElementById('b-secure').checked
      })
    };
  })()`)).value;
  check("preset lokal -> url ws", localPick && localPick.url, "ws://localhost:9001/mqtt");

  // --- 4. Tombol Tutup menutup modal ---
  await evaluate("document.getElementById('broker-close').click(); true");
  await sleep(200);
  check("tombol tutup menutup modal", (await evaluate("document.getElementById('broker-modal').hidden")).value, true);

  // --- 5. Klik backdrop menutup modal ---
  await evaluate("document.getElementById('btn-broker-settings').click(); true");
  await sleep(200);
  await evaluate("document.getElementById('broker-backdrop').click(); true");
  await sleep(200);
  check("backdrop menutup modal", (await evaluate("document.getElementById('broker-modal').hidden")).value, true);

  // --- 6. Escape menutup modal ---
  await evaluate("document.getElementById('btn-broker-settings').click(); true");
  await sleep(200);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(200);
  check("escape menutup modal", (await evaluate("document.getElementById('broker-modal').hidden")).value, true);

  // --- 7. Regresi: backdrop editor masih menutup editor ---
  await evaluate(`(function(){
    document.getElementById('btn-add').click();
    return true;
  })()`);
  await sleep(400);
  check("editor terbuka", (await evaluate("!document.getElementById('editor-modal').hidden")).value, true);
  await evaluate("document.getElementById('editor-backdrop').click(); true");
  await sleep(200);
  check("backdrop editor menutup editor", (await evaluate("document.getElementById('editor-modal').hidden")).value, true);

  // --- 8. Broker tersimpan & form terisi ulang saat modal dibuka ---
  await evaluate(`(function(){
    document.getElementById('btn-broker-settings').click();
    return true;
  })()`);
  await sleep(200);
  await evaluate(`(function(){
    // Auto-connect aktif => tombol "Hubungkan" nonaktif, putuskan dulu.
    document.getElementById('b-disconnect').click();
    return true;
  })()`);
  await sleep(600);
  await evaluate(`(function(){
    document.getElementById('b-host').value = 'contoh.local';
    document.getElementById('b-port').value = '1883';
    document.getElementById('b-connect').click();
    return true;
  })()`);
  await sleep(800);
  const saved = (await evaluate("JSON.parse(localStorage.getItem('fap_broker')||'{}')")).value;
  check("host tersimpan", saved && saved.host, "contoh.local");
  check("port tersimpan", saved && saved.port, 1883);
  await evaluate("document.getElementById('broker-close').click(); true");
  await sleep(200);
  await evaluate("document.getElementById('btn-broker-settings').click(); true");
  await sleep(300);
  check("form broker terisi ulang saat dibuka", (await evaluate("document.getElementById('b-host').value")).value, "contoh.local");

  check("tidak ada exception", exceptions.length, 0);
  exceptions.forEach((e) => console.log("  ! " + e.split("\n")[0]));

  console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
  ws.close();
  edge.kill();
  process.exit(fails === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
