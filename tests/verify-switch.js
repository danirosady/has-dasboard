// Uji switch mode operasi + switch pompa di grup HYDRO1 (mode demo) via
// Chrome DevTools Protocol. Menjalankan: node tests/verify-switch.js
//
// Cakupannya:
//  - SATU switch mode ("Mode Operasi") menggantikan dua tombol AUTO/MANUAL
//  - switch mode menampilkan status mode aktual (MANUAL/AUTO) dari
//    payload status, bukan state optimistis browser
//  - di mode AUTO, nyalakan pompa DITOLAK: switch kembali OFF + toast
//  - setelah switch mode -> MANUAL, nyalakan pompa DITERIMA
//  - publish topic sesuai kontrak firmware (hydro/hydro-test893h/...)
const fs = require("fs");
const { spawn } = require("child_process");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9337;

const GROUP = "HYDRO1";
const ROOT = "hydro/hydro-test893h/HYDRO1_OECF";
const PUMP = "Pompa Dosing Nutrisi A";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const userDir = require("os").tmpdir() + "\\edge-cdp-switch-" + Date.now();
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

  /* Helper: klik widget dengan judul tertentu di sebuah grup. */
  const clickWidget = (group, title, act) => evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    var target = null;
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group === ${JSON.stringify(group)}) target = sections[i];
    }
    if (!target) return false;
    var cards = target.querySelectorAll('.widget-card');
    for (var j=0;j<cards.length;j++){
      if (cards[j].querySelector('.widget-title').textContent === ${JSON.stringify(title)}){
        var btn = cards[j].querySelector('[data-act="${act}"]');
        if (!btn) return false;
        btn.click();
        return true;
      }
    }
    return false;
  })()`);

  /* Helper: baca state switch (label tombol + baris state + reason). */
  const readSwitch = (group, title) => evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group !== ${JSON.stringify(group)}) continue;
      var cards = sections[i].querySelectorAll('.widget-card');
      for (var j=0;j<cards.length;j++){
        if (cards[j].querySelector('.widget-title').textContent === ${JSON.stringify(title)}){
          var st = cards[j].querySelector('.w-switch-state');
          var rs = cards[j].querySelector('.w-switch-reason');
          return {
            text: cards[j].querySelector('.w-switch-text').textContent.trim(),
            state: st ? st.textContent.trim() : null,
            reason: rs ? rs.textContent.trim() : null,
          };
        }
      }
    }
    return null;
  })()`);

  /* Helper: toast yang sedang tampil. */
  const readToasts = () => evaluate(`(function(){
    var list = document.querySelectorAll('#toast-stack .toast');
    var out = [];
    for (var i=0;i<list.length;i++) out.push(list[i].textContent.trim());
    return out;
  })()`);

  /* Helper: mode aktual dibaca dari switch mode (label state), yang
     nilainya berasal dari payload `status` firmware. */
  const modeOf = (group) => evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group !== ${JSON.stringify(group)}) continue;
      var cards = sections[i].querySelectorAll('.widget-card');
      for (var j=0;j<cards.length;j++){
        if (cards[j].querySelector('.widget-title').textContent === 'Mode Operasi'){
          var v = cards[j].querySelector('.w-switch-text');
          return v ? v.textContent.trim() : null;
        }
      }
    }
    return null;
  })()`);

  /* Helper: publish topic yang dipakai widget (cek kontrak firmware). */
  const pubTopicOf = (title) => evaluate(`(function(){
    var widgets = window.Store.loadWidgets();
    for (var i=0;i<widgets.length;i++){
      if (widgets[i].title === ${JSON.stringify(title)}) return widgets[i].pubTopic;
    }
    return null;
  })()`);

  /* --- 1. Layout: satu grup, satu switch mode, tanpa tombol mode lama --- */
  const layout = await evaluate(`(function(){
    var groups = Array.prototype.map.call(document.querySelectorAll('.widget-group'), function (s){ return s.dataset.group; });
    var titles = Array.prototype.map.call(document.querySelectorAll('.widget-title'), function (t){ return t.textContent.trim(); });
    var modeSwitches = 0;
    var modeButtons = 0;
    for (var i=0;i<window.Store.loadWidgets().length;i++){
      var w = window.Store.loadWidgets()[i];
      if (w.modeSwitch === true) modeSwitches++;
      if (w.title === 'Mode AUTO' || w.title === 'Mode MANUAL') modeButtons++;
    }
    return { groups: groups, titles: titles, modeSwitches: modeSwitches, modeButtons: modeButtons };
  })()`);
  console.log("  layout: " + JSON.stringify(layout.value));
  check("satu grup HYDRO1", layout.value.groups, [GROUP]);
  check("tepat satu switch mode", layout.value.modeSwitches, 1);
  check("tidak ada tombol Mode AUTO/MANUAL", layout.value.modeButtons, 0);
  check("judul Mode Operasi ada", layout.value.titles.indexOf("Mode Operasi") >= 0, true);
  check("judul Mode Aktual dihapus", layout.value.titles.indexOf("Mode Aktual") >= 0, false);

  check("topic publish switch mode", (await pubTopicOf("Mode Operasi")).value, ROOT + "/cmd/mode");

  /* --- 2. Mode demo aktif --- */
  await evaluate("document.getElementById('sim-toggle').click(); true");
  await sleep(2600);

  const modeSwitch = await readSwitch(GROUP, "Mode Operasi");
  console.log("  " + JSON.stringify(modeSwitch.value));
  check("switch mode tampil AUTO", modeSwitch.value.text, "AUTO");
  check("baris state switch mode AUTO", modeSwitch.value.state, "State: AUTO");
  check("mode aktual dari status = AUTO", (await modeOf(GROUP)).value, "AUTO");

  /* --- 3. Di mode AUTO, nyalakan pompa ditolak --- */
  const toggled = await clickWidget(GROUP, PUMP, "toggle");
  check("switch pompa diklik", toggled.value, true);
  await sleep(900);

  const afterReject = await readSwitch(GROUP, PUMP);
  console.log("  " + JSON.stringify(afterReject.value));
  check("switch pompa tetap OFF setelah ditolak", afterReject.value.text, "OFF");
  const toasts = await readToasts();
  console.log("  toast: " + JSON.stringify(toasts.value));
  check("toast penolakan muncul", (toasts.value || []).some((t) => t.indexOf("Perintah ditolak") === 0), true);
  check("toast menyebut mode AUTO", (toasts.value || []).some((t) => t.indexOf("Sistem dalam mode AUTO") > -1), true);

  /* --- 4. Switch mode -> MANUAL --- */
  const modeClicked = await clickWidget(GROUP, "Mode Operasi", "toggle");
  check("switch mode diklik", modeClicked.value, true);
  await sleep(1200);
  const modeAfter = await readSwitch(GROUP, "Mode Operasi");
  console.log("  " + JSON.stringify(modeAfter.value));
  check("switch mode tampil MANUAL", modeAfter.value.text, "MANUAL");
  check("baris state switch mode MANUAL", modeAfter.value.state, "State: MANUAL");
  check("mode aktual dari status = MANUAL", (await modeOf(GROUP)).value, "MANUAL");

  /* --- 5. Di mode MANUAL, nyalakan pompa diterima --- */
  await clickWidget(GROUP, PUMP, "toggle");
  await sleep(1200);
  const afterManual = await readSwitch(GROUP, PUMP);
  console.log("  " + JSON.stringify(afterManual.value));
  check("switch pompa nyala", afterManual.value.text, "ON");
  check("baris state pompa MANUAL", afterManual.value.state, "State: ON · MANUAL");
  check("baris reason pompa terisi", afterManual.value.reason, "perintah manual");

  /* --- 6. Publish topic pompa sesuai kontrak firmware --- */
  check("topic publish pompa", (await pubTopicOf(PUMP)).value, ROOT + "/cmd/pump/nutrient_a");

  /* --- 7. Status resmi NORMAL/WARNING/ALARM di header --- */
  const statusOf = () => evaluate(`(function(){
    var b = document.getElementById('fw-status-badge');
    return b ? b.textContent.trim() : null;
  })()`);
  check("badge status header NORMAL", (await statusOf()).value, "NORMAL");

  check("tanpa exception", exceptions.length, 0);
  exceptions.forEach((e) => console.log("  ! " + e.split("\n")[0]));

  console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
  ws.close();
  edge.kill();
  process.exit(fails === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
