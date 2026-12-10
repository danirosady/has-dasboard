// Ambil screenshot dashboard (dipakai manual, bukan bagian dari tes).
// Menjalankan: node tests/shot.js [mode]
// mode: dashboard (default) | editor | grouptopic
const fs = require("fs");
const { spawn } = require("child_process");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9341;
const MODE = process.argv[2] || "dashboard";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const userDir = require("os").tmpdir() + "\\edge-shot-" + Date.now();
  const edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run",
    "--remote-debugging-port=" + PORT, "--user-data-dir=" + userDir,
    "--window-size=1600,1500", "about:blank",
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
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  await new Promise((r) => ws.addEventListener("open", r));

  const send = (method, params) => new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
  });
  const evaluate = async (expr) => {
    const res = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
    return res.result && res.result.result && res.result.result.value;
  };
  const shot = async (name) => {
    const res = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    fs.writeFileSync(__dirname + "\\" + name, Buffer.from(res.result.data, "base64"));
    console.log("tersimpan: tests/" + name);
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(2500);

  if (MODE === "dashboard") {
    await evaluate("document.getElementById('sim-toggle').click(); true");
    await sleep(3000);
    await shot("shot-gh-template.png");
  } else if (MODE === "switch") {
    // Switch pompa dalam kondisi AUTO (ditolak) lalu MANUAL (diterima),
    // untuk cek kontras baris "State: ON · AUTO" + baris reason.
    await evaluate("document.getElementById('sim-toggle').click(); true");
    await sleep(3000);
    await shot("shot-switch-auto.png");
    await evaluate(`(function(){
      var sections = document.querySelectorAll('.widget-group');
      var cards = sections[0].querySelectorAll('.widget-card');
      for (var j=0;j<cards.length;j++){
        if (cards[j].querySelector('.widget-title').textContent === 'Mode MANUAL'){
          cards[j].querySelector('[data-act="press"]').click();
          break;
        }
      }
      return true;
    })()`);
    await sleep(1200);
    await evaluate(`(function(){
      var sections = document.querySelectorAll('.widget-group');
      var cards = sections[0].querySelectorAll('.widget-card');
      for (var j=0;j<cards.length;j++){
        if (cards[j].querySelector('.widget-title').textContent === 'Pompa Dosing pH Up'){
          cards[j].querySelector('[data-act="toggle"]').click();
          break;
        }
      }
      return true;
    })()`);
    await sleep(1500);
    await shot("shot-switch-manual.png");
  } else if (MODE === "editor") {
    await evaluate(`(function(){
      var cards = document.querySelectorAll('.widget-card');
      for (var i=0;i<cards.length;i++){
        if (cards[i].querySelector('.widget-title').textContent === 'pH Level'){
          cards[i].querySelector('[data-act="edit"]').click();
          break;
        }
      }
      return true;
    })()`);
    await sleep(600);
    await shot("shot-editor-grouptopic.png");
  } else if (MODE === "groupedit") {
    await evaluate(`(function(){
      var sections = document.querySelectorAll('.widget-group');
      for (var i=0;i<sections.length;i++){
        if (sections[i].dataset.group === 'GH1'){
          sections[i].querySelector('[data-act="group-edit"]').click();
          break;
        }
      }
      return true;
    })()`);
    await sleep(600);
    await shot("shot-group-edit-dialog.png");
  } else if (MODE === "grouptopic") {
    await evaluate(`(function(){
      var sections = document.querySelectorAll('.widget-group');
      for (var i=0;i<sections.length;i++){
        if (sections[i].dataset.group === 'GH1'){
          sections[i].querySelector('[data-act="group-topic"]').click();
          break;
        }
      }
      return true;
    })()`);
    await sleep(600);
    await shot("shot-group-topic-dialog.png");
  }

  ws.close();
  edge.kill();
  process.exit(0);
})();
