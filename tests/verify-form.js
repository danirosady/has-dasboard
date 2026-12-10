// Uji form editor + dialog internal via Chrome DevTools Protocol (Edge headless).
// Menjalankan: node tests/verify-form.js
const fs = require("fs");
const { spawn } = require("child_process");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL_PAGE = "http://localhost/dashboard-faperta/web/";
const PORT = 9335;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function main() {
  // Profil unik per jalan: localStorage kosong tanpa perlu menghapus folder.
  const userDir = require("os").tmpdir() + "\\edge-cdp-form-" + Date.now();
  const edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-port=" + PORT, "--user-data-dir=" + userDir,
    "--window-size=1400,1200", "about:blank",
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

  // Jejak dialog bawaan browser: kalau app memakai prompt/confirm,
  // jejaknya tercatat dan tes ini gagal.
  await evaluate(`(function(){
    window.__native = [];
    window.prompt = function(){ window.__native.push('prompt'); return null; };
    window.confirm = function(){ window.__native.push('confirm'); return false; };
    return true;
  })()`);

  // --- 1. Validasi native browser dimatikan ---
  const formAttrs = await evaluate(`(function(){
    var f = document.getElementById('widget-form');
    return { noValidate: f.noValidate, hasValidate: f.hasAttribute('novalidate') };
  })()`);
  check("form pakai novalidate", formAttrs.value, { noValidate: true, hasValidate: true });

  // --- 2. Tombol Tambah Widget membuka modal yang sudah ada ---
  await evaluate("document.getElementById('btn-add').click()");
  await sleep(400);
  const opened = await evaluate(`(function(){
    return {
      modalVisible: !document.getElementById('editor-modal').hidden,
      heading: document.getElementById('w-heading').textContent,
      dialogHidden: document.getElementById('dialog-modal').hidden
    };
  })()`);
  check("modal editor terbuka", opened.value.modalVisible, true);
  check("judul modal", opened.value.heading, "Tambah Widget");
  check("dialog belum terbuka", opened.value.dialogHidden, true);

  // --- 3. Nilai di luar batas -> pesan galat dari app, bukan bubble browser ---
  const before = await evaluate("document.querySelectorAll('.widget-card').length");
  await evaluate(`(function(){
    document.getElementById('w-title').value = 'Widget Uji';
    document.getElementById('w-decimals').value = '9';
    document.getElementById('widget-form').dispatchEvent(new Event('submit', {cancelable:true, bubbles:true}));
    return true;
  })()`);
  await sleep(400);
  const invalid = await evaluate(`(function(){
    var e = document.getElementById('w-error');
    return {
      errorVisible: !e.hidden,
      errorText: e.hidden ? null : e.textContent,
      stillOpen: !document.getElementById('editor-modal').hidden,
      cards: document.querySelectorAll('.widget-card').length
    };
  })()`);
  check("pesan galat tampil di modal", invalid.value.errorVisible, true);
  check("isi pesan galat", invalid.value.errorText, "Jumlah desimal harus antara 0 dan 4.");
  check("modal tetap terbuka", invalid.value.stillOpen, true);
  check("widget tidak bertambah", invalid.value.cards, before.value);
  await shot("shot-form-error.png");

  // --- 4. Nilai valid -> tersimpan; nilai di luar rentang dijepit ---
  await evaluate(`(function(){
    document.getElementById('w-decimals').value = '1';
    document.getElementById('w-stale').value = '500';
    document.getElementById('widget-form').dispatchEvent(new Event('submit', {cancelable:true, bubbles:true}));
    return true;
  })()`);
  await sleep(500);
  const saved = await evaluate(`(function(){
    var list = JSON.parse(localStorage.getItem('fap_widgets') || '[]');
    var w = null;
    for (var i=0;i<list.length;i++) if (list[i].title === 'Widget Uji') w = list[i];
    return {
      found: !!w,
      staleMs: w ? w.staleMs : null,
      modalHidden: document.getElementById('editor-modal').hidden,
      cards: document.querySelectorAll('.widget-card').length
    };
  })()`);
  check("widget tersimpan", saved.value.found, true);
  check("stale di-clamp ke minimum", saved.value.staleMs, 1000);
  check("modal tertutup setelah simpan", saved.value.modalHidden, true);
  check("widget bertambah", saved.value.cards, before.value + 1);

  // --- 5. "+ Grup Baru" memakai dialog internal, bukan prompt browser ---
  await evaluate("document.getElementById('btn-add').click()");
  await sleep(350);
  await evaluate("document.getElementById('w-new-group').click()");
  await sleep(350);
  const dlgOpen = await evaluate(`(function(){
    return {
      native: window.__native.slice(),
      dialogVisible: !document.getElementById('dialog-modal').hidden,
      title: document.getElementById('dlg-title').textContent,
      inputVisible: !document.getElementById('dlg-input-block').hidden
    };
  })()`);
  check("tidak pakai dialog bawaan browser", dlgOpen.value.native, []);
  check("dialog internal terbuka", dlgOpen.value.dialogVisible, true);
  check("judul dialog", dlgOpen.value.title, "Grup Baru");
  check("dialog punya input teks", dlgOpen.value.inputVisible, true);
  await shot("shot-dialog.png");

  // --- 6. Nama grup duplikat ditolak di dalam dialog ---
  await evaluate(`(function(){
    document.getElementById('dlg-input').value = 'HYDRO1';
    document.getElementById('dlg-confirm').click();
    return true;
  })()`);
  await sleep(300);
  const dup = await evaluate(`(function(){
    var e = document.getElementById('dlg-error');
    return { visible: !e.hidden, text: e.hidden ? null : e.textContent, open: !document.getElementById('dialog-modal').hidden };
  })()`);
  check("nama grup duplikat ditolak", dup.value.visible, true);
  check("pesan duplikat", dup.value.text, "Grup \"HYDRO1\" sudah ada.");
  check("dialog tetap terbuka", dup.value.open, true);

  // --- 7. Nama baru diterima -> grup dibuat ---
  await evaluate(`(function(){
    document.getElementById('dlg-input').value = 'Grup Uji';
    document.getElementById('dlg-confirm').click();
    return true;
  })()`);
  await sleep(400);
  const created = await evaluate(`(function(){
    var names = [];
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++) names.push(sections[i].dataset.group);
    return {
      sections: names,
      options: Array.prototype.map.call(document.getElementById('w-group-list').options, function(o){ return o.value; }),
      fieldValue: document.getElementById('w-group').value,
      native: window.__native.slice()
    };
  })()`);
  check("grup baru ada di dashboard", created.value.sections.indexOf("Grup Uji") >= 0, true);
  check("grup baru ada di datalist", created.value.options.indexOf("Grup Uji") >= 0, true);
  check("field grup terisi", created.value.fieldValue, "Grup Uji");
  check("tetap tanpa dialog bawaan browser", created.value.native, []);

  // --- 8. Escape menutup dialog, modal editor tetap terbuka ---
  await evaluate("document.getElementById('w-new-group').click()");
  await sleep(300);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(300);
  const esc = await evaluate(`(function(){
    return {
      dialogHidden: document.getElementById('dialog-modal').hidden,
      editorOpen: !document.getElementById('editor-modal').hidden,
      native: window.__native.slice()
    };
  })()`);
  check("escape menutup dialog", esc.value.dialogHidden, true);
  check("modal editor tetap terbuka", esc.value.editorOpen, true);

  // --- 9. Hapus widget dari modal -> dialog konfirmasi internal ---
  // Tutup editor yang masih terbuka dari langkah sebelumnya.
  await evaluate("document.getElementById('w-cancel').click()");
  await sleep(300);
  await evaluate(`(function(){
    var cards = document.querySelectorAll('.widget-card');
    for (var i=0;i<cards.length;i++){
      if (cards[i].querySelector('.widget-title').textContent === 'Widget Uji'){
        cards[i].querySelector('[data-act="edit"]').click();
        break;
      }
    }
    return true;
  })()`);
  await sleep(350);
  await evaluate("document.getElementById('w-delete').click()");
  await sleep(350);
  const confirmDlg = await evaluate(`(function(){
    return {
      native: window.__native.slice(),
      dialogVisible: !document.getElementById('dialog-modal').hidden,
      title: document.getElementById('dlg-title').textContent,
      danger: document.getElementById('dlg-confirm').classList.contains('btn-danger')
    };
  })()`);
  check("hapus widget tanpa confirm browser", confirmDlg.value.native, []);
  check("dialog konfirmasi terbuka", confirmDlg.value.dialogVisible, true);
  check("judul dialog hapus", confirmDlg.value.title, "Hapus Widget");
  check("tombol hapus berbahaya", confirmDlg.value.danger, true);

  // Batal -> widget tetap ada
  await evaluate("document.getElementById('dlg-cancel').click()");
  await sleep(350);
  const cancelled = await evaluate(`(function(){
    var list = JSON.parse(localStorage.getItem('fap_widgets') || '[]');
    var found = false;
    for (var i=0;i<list.length;i++) if (list[i].title === 'Widget Uji') found = true;
    return { found: found, editorOpen: !document.getElementById('editor-modal').hidden };
  })()`);
  check("batal -> widget tetap ada", cancelled.value.found, true);
  check("batal -> editor tetap terbuka", cancelled.value.editorOpen, true);

  // Konfirmasi -> widget dihapus
  await evaluate("document.getElementById('w-delete').click()");
  await sleep(350);
  await evaluate("document.getElementById('dlg-confirm').click()");
  await sleep(450);
  const deleted = await evaluate(`(function(){
    var list = JSON.parse(localStorage.getItem('fap_widgets') || '[]');
    var found = false;
    for (var i=0;i<list.length;i++) if (list[i].title === 'Widget Uji') found = true;
    return { found: found, editorOpen: !document.getElementById('editor-modal').hidden };
  })()`);
  check("konfirmasi -> widget dihapus", deleted.value.found, false);
  check("editor ditutup setelah hapus", deleted.value.editorOpen, false);

  // --- 10. Hapus grup dari header -> dialog internal ---
  await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group === 'Grup Uji'){
        sections[i].querySelector('[data-act="group-delete"]').click();
        break;
      }
    }
    return true;
  })()`);
  await sleep(350);
  const delGroup = await evaluate(`(function(){
    return {
      native: window.__native.slice(),
      dialogVisible: !document.getElementById('dialog-modal').hidden,
      title: document.getElementById('dlg-title').textContent
    };
  })()`);
  check("hapus grup tanpa confirm browser", delGroup.value.native, []);
  check("dialog hapus grup terbuka", delGroup.value.dialogVisible, true);
  check("judul dialog hapus grup", delGroup.value.title, "Hapus Grup");
  await evaluate("document.getElementById('dlg-confirm').click()");
  await sleep(400);
  const groupGone = await evaluate(`(function(){
    var names = [];
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++) names.push(sections[i].dataset.group);
    return names.indexOf('Grup Uji');
  })()`);
  check("grup terhapus", groupGone.value, -1);

  // --- 11. Ubah grup -> dialog terisi nama lama + deskripsi ---
  await evaluate(`(function(){
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++){
      if (sections[i].dataset.group === 'HYDRO1'){
        sections[i].querySelector('[data-act="group-edit"]').click();
        break;
      }
    }
    return true;
  })()`);
  await sleep(350);
  const renameOpen = await evaluate(`(function(){
    return {
      dialogVisible: !document.getElementById('dialog-modal').hidden,
      title: document.getElementById('dlg-title').textContent,
      value: document.getElementById('dlg-input').value,
      desc: document.getElementById('dlg-input2').value
    };
  })()`);
  check("dialog ubah grup terbuka", renameOpen.value.dialogVisible, true);
  check("judul dialog ubah grup", renameOpen.value.title, "Ubah Grup");
  check("input terisi nama lama", renameOpen.value.value, "HYDRO1");
  check("input deskripsi terisi deskripsi lama", renameOpen.value.desc, "ESP32 Hydro Unit");
  await evaluate(`(function(){
    document.getElementById('dlg-input').value = 'HYDRO1 Air';
    document.getElementById('dlg-input2').value = 'Rumah Kaca Barat';
    document.getElementById('dlg-confirm').click();
    return true;
  })()`);
  await sleep(400);
  const renamed = await evaluate(`(function(){
    var names = [];
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++) names.push(sections[i].dataset.group);
    var list = JSON.parse(localStorage.getItem('fap_widgets') || '[]');
    var g = null;
    for (var j=0;j<list.length;j++) if (list[j].path === 'waterLevel') g = list[j].group;
    var settings = JSON.parse(localStorage.getItem('fap_settings') || '{}');
    var header = '';
    for (var k=0;k<sections.length;k++){
      if (sections[k].dataset.group === 'HYDRO1 Air'){
        var d = sections[k].querySelector('.group-desc');
        header = d ? d.textContent : '';
      }
    }
    return { sections: names, widgetGroup: g, desc: (settings.groupDescs || {})['HYDRO1 Air'], header: header };
  })()`);
  check("nama grup berubah di layar", renamed.value.sections.indexOf("HYDRO1 Air") >= 0, true);
  check("widget ikutrename", renamed.value.widgetGroup, "HYDRO1 Air");
  check("deskripsi ikut tersimpan di grup baru", renamed.value.desc, "Rumah Kaca Barat");
  check("deskripsi tampil di bawah nama grup", renamed.value.header, "Rumah Kaca Barat");

  // --- 12. Layout Default -> dialog konfirmasi internal ---
  await evaluate("document.getElementById('btn-reset-layout').click()");
  await sleep(350);
  const resetDlg = await evaluate(`(function(){
    return {
      native: window.__native.slice(),
      dialogVisible: !document.getElementById('dialog-modal').hidden,
      title: document.getElementById('dlg-title').textContent
    };
  })()`);
  check("layout default tanpa confirm browser", resetDlg.value.native, []);
  check("dialog layout default terbuka", resetDlg.value.dialogVisible, true);
  check("judul dialog layout default", resetDlg.value.title, "Layout Default");
  await evaluate("document.getElementById('dlg-cancel').click()");
  await sleep(300);
  const notReset = await evaluate(`(function(){
    var names = [];
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++) names.push(sections[i].dataset.group);
    return names.indexOf('HYDRO1 Air') >= 0;
  })()`);
  check("batal -> layout tidak berubah", notReset.value, true);
  await evaluate("document.getElementById('btn-reset-layout').click()");
  await sleep(300);
  await evaluate("document.getElementById('dlg-confirm').click()");
  await sleep(450);
  const resetDone = await evaluate(`(function(){
    var names = [];
    var sections = document.querySelectorAll('.widget-group');
    for (var i=0;i<sections.length;i++) names.push(sections[i].dataset.group);
    return names;
  })()`);
  check("layout kembali ke grup bawaan", resetDone.value, ["HYDRO1"]);

  // --- 13. Form switch: blok Kontrol Publish tampil rapi ---
  await evaluate(`(function(){
    var cards = document.querySelectorAll('.widget-card');
    for (var i=0;i<cards.length;i++){
      if (cards[i].querySelector('.widget-title').textContent === 'Pompa Dosing Nutrisi A'){
        cards[i].querySelector('[data-act="edit"]').click();
        break;
      }
    }
    return true;
  })()`);
  await sleep(400);
  const switchForm = await evaluate(`(function(){
    var block = document.getElementById('button-fields');
    var on = document.getElementById('w-payloadon');
    var off = document.getElementById('w-payloadoff');
    return {
      controlVisible: !block.hidden,
      onVisible: on.getBoundingClientRect().width > 0,
      offVisible: off.getBoundingClientRect().width > 0,
      sameRow: Math.abs(on.getBoundingClientRect().top - off.getBoundingClientRect().top) < 4,
      mode: document.getElementById('w-payloadmode').value
    };
  })()`);
  check("blok kontrol publish tampil", switchForm.value.controlVisible, true);
  check("payload ON tampil", switchForm.value.onVisible, true);
  check("payload OFF tampil", switchForm.value.offVisible, true);
  check("payload ON/OFF sebaris", switchForm.value.sameRow, true);
  check("mode payload bawaan", switchForm.value.mode, "fixed");
  await shot("shot-form-switch.png");
  await evaluate("document.getElementById('w-cancel').click()");

  // --- 14. Tipe widget menentukan section form yang tampil ---
  await evaluate("document.getElementById('btn-add').click()");
  await sleep(400);
  const gaugeMode = await evaluate(`(function(){
    var t = document.getElementById('w-type');
    t.value = 'gauge';
    t.dispatchEvent(new Event('change', {bubbles:true}));
    return {
      publishHidden: document.getElementById('button-fields').hidden,
      displayHidden: document.getElementById('w-section-display').hidden,
      zonesHidden: document.getElementById('w-section-zones').hidden,
      dataHidden: document.getElementById('w-section-data').hidden,
      noteHidden: document.getElementById('w-data-note').hidden,
      dataTitle: document.getElementById('w-data-title').textContent,
      focus: document.activeElement.id
    };
  })()`);
  check("mode data: blok publish disembunyikan", gaugeMode.value.publishHidden, true);
  check("mode data: section nilai tampil", gaugeMode.value.displayHidden, false);
  check("mode data: section zona tampil", gaugeMode.value.zonesHidden, false);
  check("mode data: section sumber data tampil", gaugeMode.value.dataHidden, false);
  check("mode data: catatan status disembunyikan", gaugeMode.value.noteHidden, true);
  check("mode data: judul sumber data", gaugeMode.value.dataTitle, "Sumber Data");
  check("mode data: fokus ke topic", gaugeMode.value.focus, "w-topic");
  await shot("shot-form-data-mode.png");

  const switchMode = await evaluate(`(function(){
    var t = document.getElementById('w-type');
    t.value = 'switch';
    t.dispatchEvent(new Event('change', {bubbles:true}));
    return {
      publishHidden: document.getElementById('button-fields').hidden,
      payloadHidden: document.getElementById('w-payload-block').hidden,
      switchPayloadHidden: document.getElementById('w-switch-payload-block').hidden,
      displayHidden: document.getElementById('w-section-display').hidden,
      zonesHidden: document.getElementById('w-section-zones').hidden,
      dataHidden: document.getElementById('w-section-data').hidden,
      noteHidden: document.getElementById('w-data-note').hidden,
      dataTitle: document.getElementById('w-data-title').textContent,
      focus: document.activeElement.id
    };
  })()`);
  check("mode kontrol: blok publish tampil", switchMode.value.publishHidden, false);
  check("mode switch: payload tunggal disembunyikan", switchMode.value.payloadHidden, true);
  check("mode switch: payload ON/OFF tampil", switchMode.value.switchPayloadHidden, false);
  check("mode kontrol: section nilai disembunyikan", switchMode.value.displayHidden, true);
  check("mode kontrol: section zona disembunyikan", switchMode.value.zonesHidden, true);
  check("mode kontrol: topic status tetap tampil", switchMode.value.dataHidden, false);
  check("mode kontrol: catatan status tampil", switchMode.value.noteHidden, false);
  check("mode kontrol: judul sumber data", switchMode.value.dataTitle, "Status Balik (opsional)");
  check("mode kontrol: fokus ke topic publish", switchMode.value.focus, "w-pubtopic");

  const buttonMode = await evaluate(`(function(){
    var t = document.getElementById('w-type');
    t.value = 'button';
    t.dispatchEvent(new Event('change', {bubbles:true}));
    return {
      payloadHidden: document.getElementById('w-payload-block').hidden,
      switchPayloadHidden: document.getElementById('w-switch-payload-block').hidden
    };
  })()`);
  check("mode button: payload tunggal tampil", buttonMode.value.payloadHidden, false);
  check("mode button: payload ON/OFF disembunyikan", buttonMode.value.switchPayloadHidden, true);
  await shot("shot-form-control-mode.png");
  await evaluate("document.getElementById('w-cancel').click()");

  check("tanpa exception", exceptions.length, 0);
  exceptions.forEach((e) => console.log("  ! " + e.split("\n")[0]));

  console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
  ws.close();
  edge.kill();
  process.exit(fails === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
