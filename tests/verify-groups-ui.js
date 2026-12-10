// Uji UI grup widget + main topic per grup via Chrome DevTools Protocol (Edge headless).
// Menjalankan: node --experimental-websocket tests/verify-groups-ui.js
const fs = require("fs");
const { spawn } = require("child_process");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9334;
const ROOT = "hydro/hydro-test893h/HYDRO1_OECF";
const GROUP = "HYDRO1";

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function main() {
  // Profil unik per jalan: tidak perlu menghapus folder lama, dan localStorage
  // tetap kosong karena profilnya baru.
  const userDir = require("os").tmpdir() + "\\edge-cdp-groups-" + Date.now();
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

  const TITLES = [
    "pH Level",
    "TDS",
    "Temperature",
    "Level Air Tangki",
    "Pompa Dosing Nutrisi A",
    "Pompa Dosing Nutrisi B",
    "Pompa Dosing pH Up",
    "Pompa Dosing pH Down",
    "Status Sistem",
    "Mode Operasi",
  ];

  // --- 1. Grup ter-render sesuai template firmware (satu grup HYDRO1) ---
  const groups = await evaluate(`(function(){
    var out = [];
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      var s = sections[i];
      var cards = s.querySelectorAll('.widget-card');
      var titles = [];
      for (var j=0;j<cards.length;j++) titles.push(cards[j].querySelector('.widget-title').textContent);
      out.push({ name: s.dataset.group, count: cards.length, titles: titles });
    }
    return out;
  })()`);
  console.log("  " + JSON.stringify(groups.value));
  check("jumlah section grup", groups.value.length, 1);
  check("nama grup", groups.value.map((g) => g.name), [GROUP]);
  check("widget di " + GROUP, groups.value[0].titles, TITLES);
  check("tanpa section widget tanpa grup", groups.value.filter((g) => g.name === "").length, 0);

  // --- 1b. Hanya satu switch mode, tidak ada tombol AUTO/MANUAL ---
  const modeControls = await evaluate(`(function(){
    var out = { switches: [], buttons: [] };
    var cards = document.querySelectorAll('.widget-card');
    for (var i=0;i<cards.length;i++){
      var t = cards[i].querySelector('.widget-title').textContent;
      if (cards[i].querySelector('.w-switch')) out.switches.push(t);
      if (cards[i].querySelector('.w-button') && /mode|auto|manual/i.test(t)) out.buttons.push(t);
    }
    return out;
  })()`);
  check("switch yang tampil", modeControls.value.switches, [
    "Pompa Dosing Nutrisi A",
    "Pompa Dosing Nutrisi B",
    "Pompa Dosing pH Up",
    "Pompa Dosing pH Down",
    "Mode Operasi",
  ]);
  check("tidak ada tombol AUTO/MANUAL", modeControls.value.buttons, []);

  // --- 2. Group head punya tombol aksi + deskripsi (main topic tidak tampil) ---
  const tools = await evaluate(`(function(){
    var s = document.querySelector('.widget-group');
    return {
      toggle: !!s.querySelector('[data-act="group-toggle"]'),
      editBtn: !!s.querySelector('[data-act="group-edit"]'),
      topic: !!s.querySelector('[data-act="group-topic"]'),
      del: !!s.querySelector('[data-act="group-delete"]'),
      count: s.querySelector('.group-count').textContent,
      desc: (s.querySelector('.group-desc') || {}).textContent || '',
      descBelowName: (function(){
        var h = s.querySelector('.group-heading');
        if (!h) return false;
        var kids = h.children;
        return kids.length === 2 && kids[0].className === 'group-name' && kids[1].className === 'group-desc';
      })(),
      topicBadge: !!s.querySelector('.group-topic')
    };
  })()`);
  check("grup punya tombol toggle", tools.value.toggle, true);
  check("grup punya tombol ubah grup", tools.value.editBtn, true);
  check("grup punya tombol main topic", tools.value.topic, true);
  check("grup punya tombol hapus", tools.value.del, true);
  check("jumlah widget di header", tools.value.count, "10");
  check("deskripsi tampil di bawah nama grup", tools.value.desc, "ESP32 Hydro Unit");
  check("deskripsi berada di bawah nama grup", tools.value.descBelowName, true);
  check("main topic tidak tampil di header", tools.value.topicBadge, false);

  // --- 3. Rapatkan grup, lalu cek>+ persistensi ---
  await evaluate(`document.querySelector('.widget-group [data-act="group-toggle"]').click()`);
  await sleep(300);
  const collapsed = await evaluate(`(function(){
    var s = document.querySelector('.widget-group');
    var body = s.querySelector('.group-body');
    return {
      attr: s.dataset.collapsed,
      hidden: body.getBoundingClientRect().height === 0,
      stored: JSON.parse(localStorage.getItem('fap_settings') || '{}').collapsedGroups
    };
  })()`);
  check("atribut collapsed", collapsed.value.attr, "true");
  check("isi grup tersembunyi", collapsed.value.hidden, true);
  check("status collapsed tersimpan", collapsed.value.stored, [GROUP]);

  await send("Page.navigate", { url: URL_PAGE });
  await sleep(2200);
  const afterReload = await evaluate(`(function(){
    var s = document.querySelector('.widget-group');
    return { attr: s.dataset.collapsed, name: s.dataset.group };
  })()`);
  check("collapsed bertahan setelah reload", afterReload.value, { attr: "true", name: GROUP });
  await evaluate(`document.querySelector('.widget-group [data-act="group-toggle"]').click()`);
  await sleep(200);

  // --- 4. Editor: field grup terisi + datalist + sub topic ---
  const editor = await evaluate(`(function(){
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
  const editorState = await evaluate(`(function(){
    return {
      open: !document.getElementById('editor-modal').hidden,
      group: document.getElementById('w-group').value,
      inherit: !document.getElementById('w-subtopic-block').hidden,
      checkboxGone: !document.getElementById('w-group-topic'),
      subTopic: document.getElementById('w-subtopic').value,
      topicDisabled: document.getElementById('w-topic').disabled,
      topic: document.getElementById('w-topic').value,
      options: Array.prototype.map.call(document.getElementById('w-group-list').options, function(o){ return o.value; })
    };
  })()`);
  check("modal terbuka", editorState.value.open, true);
  check("field grup terisi", editorState.value.group, GROUP);
  check("checkbox 'terikat grup' sudah dihapus", editorState.value.checkboxGone, true);
  check("terikat main topic grup (sub topic tampil)", editorState.value.inherit, true);
  check("sub topic terisi", editorState.value.subTopic, "telemetry");
  check("topic penuh tidak bisa diedit", editorState.value.topicDisabled, true);
  check("topic penuh = main + sub", editorState.value.topic, ROOT + "/telemetry");
  check("datalist grup terisi", editorState.value.options, [GROUP]);
  await shot("shot-group-editor.png");

  // --- 4b. Edit sub topic -> topic lengkap berubah ---
  await evaluate(`(function(){
    document.getElementById('w-subtopic').value = 'soil';
    document.getElementById('w-subtopic').dispatchEvent(new Event('input', {bubbles:true}));
    return true;
  })()`);
  await sleep(200);
  const subEdited = await evaluate(`document.getElementById('w-topic').value`);
  check("sub topic baru membentuk topic penuh", subEdited.value, ROOT + "/soil");
  // kembalikan ke telemetry
  await evaluate(`(function(){
    document.getElementById('w-subtopic').value = 'telemetry';
    document.getElementById('w-subtopic').dispatchEvent(new Event('input', {bubbles:true}));
    document.getElementById('widget-form').dispatchEvent(new Event('submit', {cancelable:true, bubbles:true}));
    return true;
  })()`);
  await sleep(600);

  // --- 5. Ubah main topic grup dari header grup ---
  await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group === '${GROUP}'){
        sections[i].querySelector('[data-act="group-topic"]').click();
        break;
      }
    }
    return true;
  })()`);
  await sleep(400);
  const dlgOpen = await evaluate(`!document.getElementById('dialog-modal').hidden`);
  check("dialog main topic terbuka", dlgOpen.value, true);
  await evaluate(`(function(){
    document.getElementById('dlg-input').value = 'greenhouse/gh-2';
    document.getElementById('dlg-confirm').click();
    return true;
  })()`);
  await sleep(700);
  const afterTopic = await evaluate(`(function(){
    var stored = JSON.parse(localStorage.getItem('fap_widgets') || '[]');
    var settings = JSON.parse(localStorage.getItem('fap_settings') || '{}');
    var mine = [];
    for (var i=0;i<stored.length;i++){
      if (stored[i].group === '${GROUP}') mine.push({ topic: stored[i].topic, pub: stored[i].pubTopic });
    }
    var sections = document.querySelectorAll('.widget-group');
    var header = '';
    for (var j=0;j<sections.length;j++){
      if (sections[j].dataset.group === '${GROUP}') header = sections[j].querySelector('.group-topic') ? 'masih tampil' : '';
    }
    return { mine: mine, header: header, storedTopic: (settings.groupTopics || {})['${GROUP}'] };
  })()`);
  check("main topic baru tersimpan", afterTopic.value.storedTopic, "greenhouse/gh-2");
  check("main topic tetap tidak tampil di header", afterTopic.value.header, "");
  check("semua widget grup ikut topic baru", afterTopic.value.mine.every((w) => w.topic.indexOf("greenhouse/gh-2/") === 0), true);
  check("publish topic grup ikut berubah", afterTopic.value.mine.filter((w) => w.pub).every((w) => w.pub.indexOf("greenhouse/gh-2/") === 0), true);

  // --- 5b. Main topic bertahan setelah reload ---
  await send("Page.navigate", { url: URL_PAGE });
  await sleep(2200);
  const persisted = await evaluate(`(function(){
    var settings = JSON.parse(localStorage.getItem('fap_settings') || '{}');
    var sections = document.querySelectorAll('.widget-group');
    var header = '';
    for (var j=0;j<sections.length;j++){
      if (sections[j].dataset.group === '${GROUP}') header = sections[j].querySelector('.group-topic') ? 'masih tampil' : '';
    }
    return { stored: settings.groupTopics, header: header };
  })()`);
  check("main topic tersimpan", persisted.value.stored[GROUP], "greenhouse/gh-2");
  check("main topic tetap tidak tampil setelah reload", persisted.value.header, "");

  // --- 5c. Ubah deskripsi grup -> tampil di bawah nama grup ---
  await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group === '${GROUP}'){
        sections[i].querySelector('[data-act="group-edit"]').click();
        break;
      }
    }
    return true;
  })()`);
  await sleep(400);
  const dlgDesc = await evaluate(`!document.getElementById('dialog-modal').hidden`);
  check("dialog ubah grup terbuka", dlgDesc.value, true);
  await evaluate(`(function(){
    document.getElementById('dlg-input').value = '${GROUP}';
    document.getElementById('dlg-input2').value = 'Kebun Blok B';
    document.getElementById('dlg-confirm').click();
    return true;
  })()`);
  await sleep(600);
  const afterDesc = await evaluate(`(function(){
    var settings = JSON.parse(localStorage.getItem('fap_settings') || '{}');
    var sections = document.querySelectorAll('.widget-group');
    var desc = '';
    var belowName = false;
    for (var j=0;j<sections.length;j++){
      if (sections[j].dataset.group === '${GROUP}'){
        var d = sections[j].querySelector('.group-desc');
        desc = d ? d.textContent : '';
        var h = sections[j].querySelector('.group-heading');
        if (h && h.children.length === 2) belowName = h.children[1] === d;
      }
    }
    return { stored: (settings.groupDescs || {})['${GROUP}'], desc: desc, belowName: belowName };
  })()`);
  check("deskripsi tersimpan", afterDesc.value.stored, "Kebun Blok B");
  check("deskripsi tampil di header grup", afterDesc.value.desc, "Kebun Blok B");
  check("deskripsi berada di bawah nama grup", afterDesc.value.belowName, true);

  // --- 6. Simpan widget dengan grup baru -> grup baru muncul ---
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
  await sleep(400);
  await evaluate(`(function(){
    document.getElementById('w-group').value = 'GH5';
    document.getElementById('widget-form').dispatchEvent(new Event('submit', {cancelable:true, bubbles:true}));
    return true;
  })()`);
  await sleep(600);
  const newGroup = await evaluate(`(function(){
    var out = [];
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++) out.push(sections[i].dataset.group);
    var stored = JSON.parse(localStorage.getItem('fap_widgets') || '[]');
    var g = null;
    for (var j=0;j<stored.length;j++) if (stored[j].path === 'ph' && stored[j].group === 'GH5') g = stored[j].group;
    return { sections: out, phGroup: g };
  })()`);
  check("grup baru masuk daftar", newGroup.value.sections.indexOf("GH5") >= 0, true);
  check("widget pH pindah ke grup baru", newGroup.value.phGroup, "GH5");

  // --- 7. Mode demo: widget punya nilai (bukan placeholder) ---
  await evaluate("document.getElementById('sim-toggle').click()");
  await sleep(2600);
  const live = await evaluate(`(function(){
    var out = [];
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      var cards = sections[i].querySelectorAll('.widget-card');
      var values = [];
      for (var j=0;j<cards.length;j++){
        var r = cards[j].querySelector('.gauge-readout, .num-value, .tank-readout, .w-text');
        if (r) values.push(r.textContent.trim());
      }
      out.push({ name: sections[i].dataset.group, cards: cards.length, values: values });
    }
    return out;
  })()`);
  console.log("  mode demo: " + JSON.stringify(live.value));
  check("semua grup punya widget", live.value.filter((g) => g.cards > 0).length, live.value.length);
  check("nilai demo bukan placeholder", live.value.flatMap((g) => g.values).some((v) => v && v !== "--"), true);
  await shot("shot-groups-demo.png");
  await evaluate("document.getElementById('sim-toggle').click()");
  await sleep(300);

  // --- 8. Naik/turun hanya di dalam grup yang sama ---
  // Widget pH sudah pindah ke GH5, jadi grup HYDRO1 menyisakan 16 widget.
  const moved = await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    var target = null;
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group === '${GROUP}') target = sections[i];
    }
    var cards = target.querySelectorAll('.widget-card');
    cards[0].querySelector('[data-act="down"]').click();
    return true;
  })()`);
  await sleep(500);
  const order = await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    var out = [];
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group !== '${GROUP}') continue;
      var cards = sections[i].querySelectorAll('.widget-card');
      for (var j=0;j<cards.length;j++) out.push(cards[j].querySelector('.widget-title').textContent);
    }
    return out;
  })()`);
  check("widget turun dalam grup", order.value, [
    "Temperature", "TDS", "Level Air Tangki",
    "Pompa Dosing Nutrisi A", "Pompa Dosing Nutrisi B",
    "Pompa Dosing pH Up", "Pompa Dosing pH Down",
    "Status Sistem", "Mode Operasi",
  ]);

  // --- 9. Group header tetap benar setelah pindah ---
  check("total section grup tetap", (await evaluate("document.querySelectorAll('.widget-group').length")).value, 2);
  check("tanpa error JS", exceptions.length, 0);
  exceptions.forEach((e) => console.log("  ! " + e.split("\n")[0]));

  // --- 10. HTML basi (cache lama) + JS baru: tidak boleh melempar error ---
  const newHtml = fs.readFileSync(__dirname + "\\..\\index.html", "utf8");
  const staleHtml = newHtml
    .replace(/\s*<label for="w-group">[\s\S]*?<\/small>/, "")
    .replace(/\s*<button class="btn" id="btn-add-group"[\s\S]*?<\/button>/, "")
    .replace(/class="widget-groups" id="widget-groups"/, 'class="grid" id="widget-grid"');
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/dashboard-faperta/web/", requestStage: "Request" }] });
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
  check("HTML basi: field grup memang hilang", (await evaluate("!!document.getElementById('w-group')")).value, false);
  const staleUi = await evaluate(`(function(){
    return {
      cards: document.querySelectorAll('.widget-card').length,
      banner: !!document.querySelector('.stale-banner')
    };
  })()`);
  check("HTML basi: widget tetap ter-render", staleUi.value.cards > 0, true);
  check("HTML basi: banner muncul", staleUi.value.banner, true);
  check("HTML basi: tidak ada exception", exceptions.length, 0);
  exceptions.forEach((e) => console.log("  ! " + e.split("\n")[0]));
  await send("Fetch.disable");
  ws.removeEventListener("message", onPaused);

  console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
  ws.close();
  edge.kill();
  process.exit(fails === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
