// Harness verifikasi asal instruksi pompa (origin/reason) — tanpa browser.
// Menjalankan: node tests/verify-origin.js <web-root>
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = process.argv[2];
const sandbox = { window: {}, console, document: undefined };
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);

for (const f of ["config.js", "store.js", "widgets.js"]) {
  vm.runInContext(fs.readFileSync(path.join(root, "js", f), "utf8"), sandbox, { filename: f });
}

const { AppConfig, Store, Widgets } = sandbox.window;
let fails = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fails++;
  console.log((ok ? "PASS  " : "FAIL  ") + label + " => " + JSON.stringify(actual) + (ok ? "" : " (expected " + JSON.stringify(expected) + ")"));
}

/* 1. extractValue pada path bersarang pumpOrigin.* */
const telemetry = {
  device: "ESP32-GH1",
  ph: 6.2,
  pumpPhUp: 0,
  pumpOrigin: {
    pumpNutrientA: { origin: "AUTO", reason: "TDS 180 < 250" },
    pumpPhUp: { origin: "MANUAL", reason: "perintah manual" },
    pumpPhDown: { origin: "SAFETY", reason: "ALARM: level air rendah" },
  },
};
const up = Widgets.extractValue(telemetry, "pumpOrigin.pumpPhUp");
check("extractValue pumpOrigin.pumpPhUp ditemukan", up.found, true);
check("extractValue pumpOrigin.pumpPhUp nilai", up.value, { origin: "MANUAL", reason: "perintah manual" });
check("extractValue origin pumpPhDown", Widgets.extractValue(telemetry, "pumpOrigin.pumpPhDown").value, {
  origin: "SAFETY",
  reason: "ALARM: level air rendah",
});
check("extractValue path tak ada", Widgets.extractValue(telemetry, "pumpOrigin.pumpPhZz").found, false);
check("extractValue path kosong -> payload mentah", Widgets.extractValue(telemetry, "").value, telemetry);

/* 2. Template widget switch punya originPath yang benar.
   Arsitektur 4 panel: tiap panel punya 4 switch pompa + 1 switch mode
   operasi. Jadi total switch = (4 pompa + 1 mode) x 4 panel = 20.
   Switch mode operasi tidak punya originPath karena nilainya dibaca
   dari field `mode` pada payload status. */
const PANELS = ["PANEL1", "PANEL2", "PANEL3", "PANEL4"];
const MAIN = {
  PANEL1: "hydro/panel1/HYDROPANEL1",
  PANEL2: "hydro/panel2/HYDROPANEL2",
  PANEL3: "hydro/panel3/HYDROPANEL3",
  PANEL4: "hydro/panel4/HYDROPANEL4",
};
const defaults = AppConfig.DEFAULT_WIDGETS;
const switches = defaults.filter((w) => w.type === "switch");
const pumpSwitches = switches.filter((w) => String(w.path).indexOf("pump") === 0);
const modeSwitches = switches.filter((w) => w.modeSwitch === true);
check("jumlah switch default", switches.length, 20);
check("jumlah switch pompa", pumpSwitches.length, 16);
check("jumlah switch mode", modeSwitches.length, 4);
PANELS.forEach(function (group) {
  check("jumlah switch panel " + group,
    switches.filter((w) => w.group === group).length, 5);
});
check("originPath switch pompa pH Up", switches.find((w) => w.path === "pumpPhUp").originPath, "pumpOrigin.pumpPhUp");
check("originPath switch pompa nutri A", switches.find((w) => w.path === "pumpNutrientA").originPath, "pumpOrigin.pumpNutrientA");
check(
  "semua switch pompa punya originPath",
  pumpSwitches.every((w) => w.originPath === "pumpOrigin." + w.path),
  true
);
check("switch mode tidak punya originPath", modeSwitches[0].originPath, "");

/* 3. normalizeWidget menyimpan originPath (persistent) dan me-reset nilai runtime */
const normalized = Store.normalizeWidget({ id: "x", type: "switch", title: "Pompa", path: "pumpPhUp", originPath: "pumpOrigin.pumpPhUp" });
check("originPath dipertahankan", normalized.originPath, "pumpOrigin.pumpPhUp");
check("origin runtime di-reset", normalized.origin, "");
check("reason runtime di-reset", normalized.reason, "");
check("originPath default kosong", Store.normalizeWidget({ id: "y", type: "switch", title: "Pompa" }).originPath, "");

/* 4. Migrasi mengisi originPath pada switch lama — idempoten */
function legacySwitch(id, path, title) {
  return Store.normalizeWidget({
    id: id, type: "switch", title: title, group: "GH1", groupTopic: true,
    subTopic: "telemetry", topic: "hydro/GH1/telemetry", path: path,
    pubSubTopic: "cmd", pubTopic: "hydro/GH1/cmd",
    pubPayloadOn: '{"device":"ESP32","cmd":"PUMP_ON"}',
    pubPayloadOff: '{"device":"ESP32","cmd":"PUMP_OFF"}',
    pubPayload: "", payloadMode: "fixed", label: title,
  });
}
const legacy = [
  legacySwitch("l1", "pumpNutrientA", "Pompa Dosing Nutrisi A"),
  legacySwitch("l2", "pumpPhA", "Pompa Dosing pH A"),
  legacySwitch("l3", "pumpPhB", "Pompa Dosing pH B"),
];
const migSettings = {
  simMode: false, groups: ["GH1"], groupTopics: { GH1: "hydro/GH1" },
  ghContractAdded: false, collapsedGroups: [],
};
Store.migrateGhContract(legacy, migSettings);
check("migrasi: path pH A -> pH Up", legacy[1].path, "pumpPhUp");
check("migrasi: judul pH Up", legacy[1].title, "Pompa Dosing pH Up");
check("migrasi: path pH B -> pH Down", legacy[2].path, "pumpPhDown");
check("migrasi: originPath switch nutri A", legacy[0].originPath, "pumpOrigin.pumpNutrientA");
check("migrasi: originPath switch pH Up", legacy[1].originPath, "pumpOrigin.pumpPhUp");
check("migrasi: originPath switch pH Down", legacy[2].originPath, "pumpOrigin.pumpPhDown");
check("migrasi: flag ghContractAdded", migSettings.ghContractAdded, true);

// Idempoten: jalankan lagi pada hasil migrasi.
const before = JSON.stringify(legacy.map((w) => [w.path, w.originPath, w.pubSubTopic, w.pubPayloadOn]));
Store.migrateGhContract(legacy, migSettings);
const after = JSON.stringify(legacy.map((w) => [w.path, w.originPath, w.pubSubTopic, w.pubPayloadOn]));
check("migrasi idempoten", after, before);

/* 5. Migrasi pada widget yang sudah punya originPath tidak menimpa */
const custom = [
  Store.normalizeWidget({
    id: "c1", type: "switch", title: "Pompa Kustom", group: "GH1", groupTopic: true,
    subTopic: "telemetry", path: "pumpPhUp", originPath: "custom.origin",
    pubPayloadOn: "ON", pubPayloadOff: "OFF",
  }),
];
Store.migrateGhContract(custom, { simMode: false, groups: ["GH1"], groupTopics: { GH1: "hydro/GH1" }, ghContractAdded: false });
check("originPath kustom tidak ditimpa", custom[0].originPath, "custom.origin");

console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
process.exit(fails === 0 ? 0 : 1);
