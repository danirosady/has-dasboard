// Harness verifikasi layout 4 panel + persistensi snapshot server (tanpa browser).
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = process.argv[2] || process.cwd();
const store = {};
const sandbox = { window: {}, console, document: undefined, localStorage: store };
sandbox.window.window = sandbox.window;
sandbox.window.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
};
vm.createContext(sandbox);

for (const f of ["config.js", "store.js", "widgets.js"]) {
  vm.runInContext(fs.readFileSync(path.join(root, "js", f), "utf8"), sandbox, { filename: f });
}

const { AppConfig, Store } = sandbox.window;
let fails = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fails++;
  console.log((ok ? "PASS  " : "FAIL  ") + label + " => " + JSON.stringify(actual) + (ok ? "" : " (expected " + JSON.stringify(expected) + ")"));
}

const ROOT = "hydro/hydro-test893h/HYDRO1_OECF";
const PANELS = ["PANEL1", "PANEL2", "PANEL3", "PANEL4"];
const MAIN = {
  PANEL1: "hydro/panel1/HYDROPANEL1",
  PANEL2: "hydro/panel2/HYDROPANEL2",
  PANEL3: "hydro/panel3/HYDROPANEL3",
  PANEL4: "hydro/panel4/HYDROPANEL4",
};

const expectedTitles = [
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

/* ── 1. Template default: 4 grup x 10 widget = 40 widget ───── */
const defaults = AppConfig.DEFAULT_WIDGETS;
check("jumlah widget default", defaults.length, 40);
check("grup default", AppConfig.DEFAULT_GROUPS, PANELS);
check("main topic default", AppConfig.DEFAULT_GROUP_TOPICS, MAIN);
check("deskripsi default", AppConfig.DEFAULT_GROUP_DESCS, {
  PANEL1: "Hydro Panel 1",
  PANEL2: "Hydro Panel 2",
  PANEL3: "Hydro Panel 3",
  PANEL4: "Hydro Panel 4",
});

/* ── 2. Tiap grup punya 10 widget dengan konfigurasi sama ───── */
PANELS.forEach((group) => {
  const list = defaults.filter((w) => w.group === group);
  check("jumlah widget " + group, list.length, 10);
  check("judul widget " + group, list.map((w) => w.title), expectedTitles);
});

/* Konfigurasi tiap grup harus identik (beda hanya group/topic). */
const strip = (w) => {
  const c = Object.assign({}, w);
  delete c.id; delete c.group; delete c.topic; delete c.pubTopic;
  delete c.availabilityTopic; delete c.stateTopic;
  return c;
};
const base = defaults.filter((w) => w.group === "PANEL1").map(strip);
PANELS.slice(1).forEach((group) => {
  check("konfigurasi identik " + group, defaults.filter((w) => w.group === group).map(strip), base);
});

/* ── 3. Topic lengkap mengikuti main topic tiap panel ───────── */
PANELS.forEach((group) => {
  const main = MAIN[group];
  check("topic telemetry " + group,
    defaults.find((w) => w.path === "ph" && w.group === group).topic,
    main + "/telemetry");
  check("topic status system " + group,
    defaults.find((w) => w.type === "system" && w.group === group).topic,
    main + "/status");
  check("topic availability " + group,
    defaults.find((w) => w.type === "system" && w.group === group).availabilityTopic,
    main + "/availability");
  check("topic publish pompa A " + group,
    defaults.find((w) => w.path === "pumpNutrientA" && w.group === group).pubTopic,
    main + "/cmd/pump/nutrient_a");
  check("topic publish mode " + group,
    defaults.find((w) => w.modeSwitch === true && w.group === group).pubTopic,
    main + "/cmd/mode");
  check("topic state pompa A " + group,
    defaults.find((w) => w.path === "pumpNutrientA" && w.group === group).stateTopic,
    main + "/pump/nutrient_a/state");
});

/* ── 4. Switch mode: satu per panel ─────────────────────────── */
check("jumlah switch mode", defaults.filter((w) => w.modeSwitch === true).length, 4);
check("judul switch mode", defaults.filter((w) => w.modeSwitch === true).map((w) => w.title), ["Mode Operasi", "Mode Operasi", "Mode Operasi", "Mode Operasi"]);
check("tidak ada tombol mode terpisah",
  defaults.filter((w) => w.type === "button" && /mode|auto|manual/i.test(String(w.title || ""))).length, 0);
check("tidak ada widget button", defaults.filter((w) => w.type === "button").length, 0);
check("tidak ada widget officialStatus", defaults.filter((w) => w.officialStatus === true).length, 0);
check("peta severity firmware", AppConfig.FIRMWARE_STATUS_SEVERITY,
  { ALARM: "crit", WARNING: "warn", NORMAL: "ok" });

/* ── 5. Migrasi legacy 1 panel -> 4 panel ───────────────────── */
const legacyWidgets = [];
["ph", "tds", "temperature", "waterLevel"].forEach((p, i) => {
  legacyWidgets.push(Store.normalizeWidget({
    id: "legacy_" + p, type: "gauge", title: p.toUpperCase(), group: "HYDRO1",
    groupTopic: true, subTopic: "telemetry", topic: ROOT + "/telemetry", path: p,
    zones: { warn: 10 + i, crit: 20 + i }, color: "#38BDF8",
  }));
});
legacyWidgets.push(Store.normalizeWidget({
  id: "legacy_pump", type: "switch", title: "Pompa Dosing Nutrisi A", group: "HYDRO1",
  groupTopic: true, subTopic: "telemetry", topic: ROOT + "/telemetry", path: "pumpNutrientA",
  pubSubTopic: "cmd/pump/nutrient_a", pubTopic: ROOT + "/cmd/pump/nutrient_a",
  stateSub: "pump/nutrient_a/state", stateTopic: ROOT + "/pump/nutrient_a/state",
  zones: null, color: "#FBBF24",
}));
legacyWidgets.push(Store.normalizeWidget({
  id: "legacy_mode", type: "switch", title: "Mode Operasi", group: "HYDRO1",
  groupTopic: true, subTopic: "status", topic: ROOT + "/status", path: "mode",
  pubSubTopic: "cmd/mode", pubTopic: ROOT + "/cmd/mode",
  modeSwitch: true, switchOnValue: "MANUAL", switchOffValue: "AUTO",
  pubPayloadOn: "MANUAL", pubPayloadOff: "AUTO", zones: null,
}));

const legacySettings = {
  simMode: false, groups: ["HYDRO1"], collapsedGroups: [],
  groupTopics: { HYDRO1: ROOT }, groupTopicsAdded: true,
  groupDescs: {}, groupDescsAdded: true,
  ghTemplateAdded: true, ghTankAdded: true, switchAdded: true,
  lowerZonesAdded: true, waterAdded: true, groupsAdded: true,
  ghContractAdded: true, firmwareContractAdded: true, headerStatusContractAdded: true,
  multiPanelGroupsAdded: false,
};

/* Kustomisasi yang harus ikut ke 4 panel. */
legacyWidgets[0].title = "pH Kustom";
legacyWidgets[0].zones = { warn: 6.2, crit: 7.4, warnLow: 5.1, critLow: 4.9 };

const migrated = Store.migrateMultiPanelGroups(legacyWidgets, legacySettings);

check("jumlah widget setelah migrasi", migrated.length, 6 * 4);
check("grup setelah migrasi", legacySettings.groups, PANELS);
check("flag migrasi di-set", legacySettings.multiPanelGroupsAdded, true);
check("main topic tiap panel", legacySettings.groupTopics, MAIN);
check("deskripsi tiap panel", legacySettings.groupDescs, {
  PANEL1: "Hydro Panel 1", PANEL2: "Hydro Panel 2",
  PANEL3: "Hydro Panel 3", PANEL4: "Hydro Panel 4",
});

/* Kustomisasi ikut terbawa ke semua panel. */
PANELS.forEach((group) => {
  const ph = migrated.find((w) => w.path === "ph" && w.group === group);
  check("judul kustom " + group, ph.title, "pH Kustom");
  check("zona kustom " + group, ph.zones, { warn: 6.2, crit: 7.4, warnLow: 5.1, critLow: 4.9 });
  check("topic kustom " + group, ph.topic, MAIN[group] + "/telemetry");
  check("pubTopic pompa " + group,
    migrated.find((w) => w.path === "pumpNutrientA" && w.group === group).pubTopic,
    MAIN[group] + "/cmd/pump/nutrient_a");
  check("stateTopic pompa " + group,
    migrated.find((w) => w.path === "pumpNutrientA" && w.group === group).stateTopic,
    MAIN[group] + "/pump/nutrient_a/state");
  check("pubTopic mode " + group,
    migrated.find((w) => w.modeSwitch === true && w.group === group).pubTopic,
    MAIN[group] + "/cmd/mode");
});

/* Id kloning unik, widget sumber tidak muncul dobel. */
const ids = migrated.map((w) => w.id);
check("id kloning unik", new Set(ids).size, ids.length);
check("tidak ada widget sumber tersisa", migrated.filter((w) => w.group === "HYDRO1").length, 0);

/* Idempoten: migrasi kedua tidak mengubah apa pun. */
const again = Store.migrateMultiPanelGroups(migrated, legacySettings);
check("migrasi kedua idempoten", again.length, migrated.length);
check("migrasi kedua grup sama", legacySettings.groups, PANELS);

/* ── 5b. Regression: state lama sudah punya 4 panel + grup legacy ──
   Browser yang sudah pernah migrasi masih menyimpan grup legacy
   (GH2/GH3/GH4). Migrasi ulang harus membersihkan sisanya. */
const staleWidgets = migrated.map((w) => Object.assign({}, w));
["GH2", "GH3", "GH4"].forEach((legacy, gi) => {
  migrated.slice(0, 3).forEach((w, wi) => {
    staleWidgets.push(Store.normalizeWidget(Object.assign({}, w, {
      id: "stale_" + legacy + "_" + wi,
      group: legacy,
      topic: "hydro/legacy/" + legacy + "/" + w.subTopic,
    })));
  });
});

const staleSettings = {
  simMode: false,
  groups: PANELS.concat(["GH2", "GH3", "GH4"]),
  collapsedGroups: [],
  groupTopics: Object.assign({}, MAIN, {
    GH2: "hydro/hydro-test893h/HYDRO1_OECF",
    GH3: "hydro/hydro-test893h/HYDRO1_OECF",
    GH4: "hydro/hydro-test893h/HYDRO1_OECF",
  }),
  groupDescs: { PANEL1: "Hydro Panel 1", GH2: "Legacy 2", GH3: "Legacy 3", GH4: "Legacy 4" },
  groupTopicsAdded: true, groupDescsAdded: true,
  ghTemplateAdded: true, ghTankAdded: true, switchAdded: true,
  lowerZonesAdded: true, waterAdded: true, groupsAdded: true,
  ghContractAdded: true, firmwareContractAdded: true, headerStatusContractAdded: true,
  multiPanelGroupsAdded: true,
};

const cleaned = Store.migrateMultiPanelGroups(staleWidgets, staleSettings);
check("legacy: widget grup lama dibuang",
  cleaned.filter((w) => ["GH2", "GH3", "GH4"].indexOf(w.group) >= 0).length, 0);
check("legacy: jumlah widget tetap 4 panel", cleaned.length, migrated.length);
check("legacy: grup hanya 4 panel", staleSettings.groups, PANELS);
check("legacy: main topic legacy dihapus",
  Object.keys(staleSettings.groupTopics).filter((k) => k.indexOf("GH") === 0).length, 0);
check("legacy: deskripsi legacy dihapus",
  Object.keys(staleSettings.groupDescs).filter((k) => k.indexOf("GH") === 0).length, 0);
check("legacy: main topic panel utuh",
  staleSettings.groupTopics, MAIN);

/* ── 6. Kontrak firmware per panel ──────────────────────────── */
const contractSettings = {
  simMode: false, groups: PANELS.slice(), collapsedGroups: [],
  groupTopics: Object.assign({}, MAIN), groupTopicsAdded: true,
  groupDescs: {}, groupDescsAdded: true,
  ghTemplateAdded: true, ghTankAdded: true, switchAdded: true,
  lowerZonesAdded: true, waterAdded: true, groupsAdded: true,
  ghContractAdded: true, firmwareContractAdded: false, headerStatusContractAdded: true,
  multiPanelGroupsAdded: true,
};
const contractWidgets = migrated.slice();
const contracted = Store.migrateFirmwareContract(contractWidgets, contractSettings);
PANELS.forEach((group) => {
  check("switch mode per panel " + group, contracted.filter((w) => w.modeSwitch === true && w.group === group).length, 1);
  check("widget system per panel " + group, contracted.filter((w) => w.type === "system" && w.group === group).length, 1);
  check("jumlah switch pompa " + group,
    contracted.filter((w) => w.group === group && /pumpNutrient|pumpPh/.test(String(w.path || ""))).length, 4);
  check("topic status mode " + group,
    contracted.find((w) => w.modeSwitch === true && w.group === group).topic,
    MAIN[group] + "/status");
});
check("total widget setelah kontrak", contracted.length, 40);

/* Kontrak kedua jalan tidak menambah widget. */
const contracted2 = Store.migrateFirmwareContract(contracted, contractSettings);
check("kontrak idempoten", contracted2.length, contracted.length);

/* ── 7. Snapshot server: build + apply ──────────────────────── */
const snapSettings = {
  version: 1, simMode: true,
  groups: PANELS.slice(), collapsedGroups: ["PANEL2"],
  groupTopics: Object.assign({}, MAIN),
  groupDescs: { PANEL1: "Blok A" },
  switchAdded: true, lowerZonesAdded: true, waterAdded: true,
  groupsAdded: true, groupTopicsAdded: true, groupDescsAdded: true,
  ghTemplateAdded: true, ghTankAdded: true, ghContractAdded: true,
  firmwareContractAdded: true, headerStatusContractAdded: true,
  multiPanelGroupsAdded: true,
};
const snapshot = Store.buildServerSnapshot(contracted, { host: "localhost", port: 9001 }, snapSettings);
check("snapshot punya widgets", Array.isArray(snapshot.widgets) && snapshot.widgets.length, 40);
check("snapshot punya broker", snapshot.broker.port, 9001);
check("snapshot simMode", snapshot.simMode, true);
check("snapshot collapsedGroups", snapshot.collapsedGroups, ["PANEL2"]);
check("snapshot migrations", snapshot.migrations.multiPanelGroupsAdded, true);

const applied = Store.applyServerSnapshot(JSON.parse(JSON.stringify(snapshot)));
check("apply jumlah widget", applied.widgets.length, 40);
check("apply broker", applied.broker.port, 9001);
check("apply grup", applied.settings.groups, PANELS);
check("apply main topic", applied.settings.groupTopics, MAIN);
check("apply collapsed", applied.settings.collapsedGroups, ["PANEL2"]);
check("apply simMode", applied.settings.simMode, true);
check("apply deskripsi", applied.settings.groupDescs.PANEL1, "Blok A");
check("apply flag migrasi", applied.settings.multiPanelGroupsAdded, true);

/* Snapshot server lama (tanpa settings/migrations) tidak memaksa flag true,
   supaya migrasi 4 panel tetap bisa jalan. */
const oldSnapshot = { widgets: snapshot.widgets, broker: snapshot.broker, groups: PANELS };
const appliedOld = Store.applyServerSnapshot(oldSnapshot);
check("snapshot lama: flag migrasi tidak dipaksa true", appliedOld.settings.multiPanelGroupsAdded, false);

/* ── 8. Export / import ─────────────────────────────────────── */
const exported = Store.exportConfig(contracted, { host: "localhost" }, snapSettings);
check("export groupTopics", exported.groupTopics.PANEL4, MAIN.PANEL4);
const imported = Store.importConfig(JSON.stringify(exported));
check("import groupTopics", imported.groupTopics.PANEL2, MAIN.PANEL2);
check("import jumlah widget", imported.widgets.length, 40);
check("import grup", imported.groups, PANELS);

/* ── 9. Operasi grup lama tetap jalan ───────────────────────── */
const settings3 = { groups: [], collapsedGroups: [] };
check("addGroup nama valid", Store.addGroup(settings3, "GH5"), true);
check("addGroup duplikat", Store.addGroup(settings3, "GH5"), false);
check("addGroup kosong", Store.addGroup(settings3, "   "), false);
check("daftar grup setelah add", settings3.groups, ["GH5"]);

const settings4 = { groups: ["PANEL1"], groupTopics: { PANEL1: MAIN.PANEL1 }, collapsedGroups: [] };
Store.renameGroup(settings4, "PANEL1", "PANEL1-Rename");
check("main topic ikut rename", settings4.groupTopics["PANEL1-Rename"], MAIN.PANEL1);
check("main topic lama hilang", settings4.groupTopics.PANEL1, undefined);

const settings5 = { groups: ["PANEL1"], groupTopics: { PANEL1: MAIN.PANEL1 }, collapsedGroups: [] };
Store.removeGroup(settings5, "PANEL1");
check("main topic terhapus", settings5.groupTopics.PANEL1, undefined);

/* ── 10. Urutan grup & peta grup ────────────────────────────── */
const widgets = [
  Store.normalizeWidget({ id: "1", title: "A", group: "PANEL4" }),
  Store.normalizeWidget({ id: "2", title: "B", group: "PANEL1" }),
  Store.normalizeWidget({ id: "3", title: "C" }),
];
const order = Store.groupOrder(widgets, { groups: PANELS });
check("urutan grup", order, ["PANEL1", "PANEL2", "PANEL3", "PANEL4", ""]);
const byGroup = Store.widgetsByGroup(widgets, { groups: PANELS });
check("isi PANEL1", byGroup.get("PANEL1").map((w) => w.id), ["2"]);
check("isi PANEL4", byGroup.get("PANEL4").map((w) => w.id), ["1"]);
check("isi tanpa grup", byGroup.get("").map((w) => w.id), ["3"]);

/* ── 11. groupMainTopic & joinTopic ─────────────────────────── */
const sMain = { groups: PANELS, groupTopics: Object.assign({}, MAIN) };
check("groupMainTopic PANEL3", Store.groupMainTopic(sMain, "PANEL3"), MAIN.PANEL3);
check("joinTopic", Store.joinTopic("hydro/panel1/HYDROPANEL1", "/telemetry"), "hydro/panel1/HYDROPANEL1/telemetry");

console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
process.exit(fails === 0 ? 0 : 1);
