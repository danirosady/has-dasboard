// Harness verifikasi kontrak firmware ESP32 (hydro_mqtt.h + config.h)
// tanpa browser.
// Menjalankan: node tests/verify-mqtt-contract.js <web-root>
//
// Kontrak yang diuji:
//   main topic  : hydro/panelN/HYDROPANELN (4 panel)
//   root legacy : hydro/hydro-test893h/HYDRO1_OECF
//   broker      : broker.avisha.id (TCP 8084 di ESP32, WebSocket 8083 di browser)
//   grup        : PANEL1..PANEL4, tiap panel punya kontrak lengkap
//   mode        : SATU switch per panel (ON=MANUAL / OFF=AUTO), publish polos ke cmd/mode
//   status      : field `status` = NORMAL | WARNING | ALARM (officialStatus)
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = process.argv[2];
const sandbox = { window: {}, console, document: undefined };
sandbox.window.window = sandbox.window;
sandbox.window.localStorage = undefined;
vm.createContext(sandbox);

for (const f of ["config.js", "store.js", "widgets.js"]) {
  vm.runInContext(fs.readFileSync(path.join(root, "js", f), "utf8"), sandbox, { filename: f });
}

const { AppConfig, Store, Widgets } = sandbox.window;
const ROOT = "hydro/hydro-test893h/HYDRO1_OECF";
const PANELS = ["PANEL1", "PANEL2", "PANEL3", "PANEL4"];
const MAIN = {
  PANEL1: "hydro/panel1/HYDROPANEL1",
  PANEL2: "hydro/panel2/HYDROPANEL2",
  PANEL3: "hydro/panel3/HYDROPANEL3",
  PANEL4: "hydro/panel4/HYDROPANEL4",
};

let fails = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) fails++;
  console.log(
    (ok ? "PASS  " : "FAIL  ") + label + " => " + JSON.stringify(actual) +
      (ok ? "" : " (expected " + JSON.stringify(expected) + ")")
  );
}

/* ── 1. Root topic & broker default ─────────────────────────── */
check("root firmware", AppConfig.FIRMWARE_ROOT, ROOT);
check("topic root firmware", AppConfig.FIRMWARE_TOPIC_ROOT, "hydro/hydro-test893h");
check("broker default host", AppConfig.DEFAULT_BROKER.host, "broker.avisha.id");
check("broker default port (WebSocket TLS)", AppConfig.DEFAULT_BROKER.port, 8084);
check("broker default path", AppConfig.DEFAULT_BROKER.path, "/mqtt");
check("broker default TLS", AppConfig.DEFAULT_BROKER.secure, true);
check("broker default username", AppConfig.DEFAULT_BROKER.username, "hydro");
check("broker default password", AppConfig.DEFAULT_BROKER.password, "rahasia33");
check("broker default preset", AppConfig.DEFAULT_BROKER.preset, "firmware");
check("preset firmware ada", !!AppConfig.BROKER_PRESETS.firmware, true);
check("preset firmware secure", AppConfig.BROKER_PRESETS.firmware.secure, true);
check("preset firmware host", AppConfig.BROKER_PRESETS.firmware.host, "broker.avisha.id");
check("preset firmware port", AppConfig.BROKER_PRESETS.firmware.port, 8084);
check("preset firmware path", AppConfig.BROKER_PRESETS.firmware.path, "/mqtt");
check("host yang butuh auth terdaftar", AppConfig.BROKER_AUTH_HOSTS, ["broker.avisha.id"]);

/* ── 2. Empat grup panel ────────────────────────────────────── */
check("grup default", AppConfig.DEFAULT_GROUPS, PANELS);
check("main topic default", AppConfig.DEFAULT_GROUP_TOPICS, MAIN);

const defaults = AppConfig.DEFAULT_WIDGETS;
check("semua widget di empat panel",
  Array.from(new Set(defaults.map((w) => w.group))), PANELS);

/* ── 3. Switch pompa: empat topic cmd/pump/* per panel ───────── */
const pumps = [
  ["pumpNutrientA", "cmd/pump/nutrient_a"],
  ["pumpNutrientB", "cmd/pump/nutrient_b"],
  ["pumpPhUp", "cmd/pump/ph_up"],
  ["pumpPhDown", "cmd/pump/ph_down"],
];
PANELS.forEach(function (group) {
  const main = MAIN[group];
  pumps.forEach(function (pair) {
    const w = defaults.find((x) => x.group === group && x.path === pair[0]);
    check("pompa " + group + " " + pair[0] + " ada", !!w, true);
    check("pompa " + group + " " + pair[0] + " subTopic", w.subTopic, "telemetry");
    check("pompa " + group + " " + pair[0] + " topic", w.topic, main + "/telemetry");
    check("pompa " + group + " " + pair[0] + " pubSubTopic", w.pubSubTopic, pair[1]);
    check("pompa " + group + " " + pair[0] + " pubTopic", w.pubTopic, main + "/" + pair[1]);
    check("pompa " + group + " " + pair[0] + " payload", [w.pubPayloadOn, w.pubPayloadOff], ["ON", "OFF"]);
    check("pompa " + group + " " + pair[0] + " originPath", w.originPath, "pumpOrigin." + pair[0]);
  });
});

/* ── 4. Sensor dari telemetry firmware (per panel) ───────────── */
PANELS.forEach(function (group) {
  ["ph", "tds", "temperature", "waterLevel"].forEach(function (p) {
    const w = defaults.find((x) => x.group === group && x.path === p);
    check("sensor " + group + " " + p + " ada", !!w, true);
    check("sensor " + group + " " + p + " topic", w.topic, MAIN[group] + "/telemetry");
  });
});

/* ── 5. Widget system consolidated (topic status + availability) per panel ─ */
PANELS.forEach(function (group) {
  const main = MAIN[group];
  const sysWidget = defaults.find((x) => x.type === "system" && x.group === group);
  check("widget system " + group + " ada", !!sysWidget, true);
  check("widget system " + group + " topic", sysWidget.topic, main + "/status");
  check("widget system " + group + " subTopic", sysWidget.subTopic, "status");
  check("widget system " + group + " topic availability", sysWidget.availabilityTopic, main + "/availability");
  check("widget system " + group + " path kosong", sysWidget.path, "");
});
check("tidak ada widget status per-field",
  defaults.filter((x) => x.subTopic === "status" && x.path && !x.modeSwitch).length, 0);

/* Severity mengikuti NORMAL / WARNING / ALARM dari firmware. */
const severityOf = (value) => {
  const map = AppConfig.FIRMWARE_STATUS_SEVERITY;
  return map[value] || "unknown";
};
check("severity NORMAL", severityOf("NORMAL"), "ok");
check("severity WARNING", severityOf("WARNING"), "warn");
check("severity ALARM", severityOf("ALARM"), "crit");

/* ── 6. Widget availability digabung ke widget system ─────────── */
PANELS.forEach(function (group) {
  const avail = defaults.find((x) => x.group === group && x.subTopic === "availability");
  check("tidak ada widget availability terpisah " + group, !!avail, false);
});

/* ── 7. SATU switch mode operasi per panel ──────────────────── */
check("jumlah switch mode", defaults.filter((x) => x.modeSwitch === true).length, 4);
PANELS.forEach(function (group) {
  const main = MAIN[group];
  const modeSwitch = defaults.find((x) => x.modeSwitch === true && x.group === group);
  check("switch mode " + group + " ada", !!modeSwitch, true);
  check("switch mode " + group + " title", modeSwitch.title, "Mode Operasi");
  check("switch mode " + group + " tipe", modeSwitch.type, "switch");
  check("switch mode " + group + " subTopic", modeSwitch.subTopic, "status");
  check("switch mode " + group + " topic", modeSwitch.topic, main + "/status");
  check("switch mode " + group + " path", modeSwitch.path, "mode");
  check("switch mode " + group + " pubSubTopic", modeSwitch.pubSubTopic, "cmd/mode");
  check("switch mode " + group + " pubTopic", modeSwitch.pubTopic, main + "/cmd/mode");
  check("switch mode " + group + " payload ON", modeSwitch.pubPayloadOn, "MANUAL");
  check("switch mode " + group + " payload OFF", modeSwitch.pubPayloadOff, "AUTO");
  check("switch mode " + group + " nilai ON", modeSwitch.switchOnValue, "MANUAL");
  check("switch mode " + group + " nilai OFF", modeSwitch.switchOffValue, "AUTO");
});

/* Tidak ada tombol mode terpisah lagi. */
check("tidak ada tombol Mode AUTO", defaults.filter((w) => w.title === "Mode AUTO").length, 0);
check("tidak ada tombol Mode MANUAL", defaults.filter((w) => w.title === "Mode MANUAL").length, 0);

/* Switch mode: nilai "MANUAL" = ON, "AUTO" = OFF. */
const modeWidget = Store.normalizeWidget({
  id: "m1", type: "switch", title: "Mode Operasi", group: "PANEL1",
  subTopic: "status", path: "mode", modeSwitch: true,
  switchOnValue: "MANUAL", switchOffValue: "AUTO",
});
check("mode MANUAL dihitung ON", Widgets.modeValueOf(modeWidget, "MANUAL"), "MANUAL");
check("mode AUTO dihitung OFF", Widgets.modeValueOf(modeWidget, "AUTO"), "AUTO");

/* ── 8. Tombol Clear Alarm pindah ke header (bukan widget) ────── */
PANELS.forEach(function (group) {
  const clear = defaults.find((x) => x.type === "button" && x.group === group);
  check("tidak ada widget Clear Alarm " + group, !!clear, false);
});
check("topic clear alarm dari header",
  AppConfig.FIRMWARE_ROOT + "/cmd/alarm_clear", ROOT + "/cmd/alarm_clear");
check("topic clear alarm per panel",
  MAIN.PANEL1 + "/cmd/alarm_clear", "hydro/panel1/HYDROPANEL1/cmd/alarm_clear");

/* ── 9. Migrasi layout lama -> kontrak firmware (per grup) ──── */
function legacyWidget(raw) {
  return Store.normalizeWidget(raw);
}
const legacy = [
  // Dua grup lama (hydro/GH1..GH2) + sensor + pompa.
  legacyWidget({
    id: "o1", type: "gauge", title: "pH Level", group: "GH1", groupTopic: true,
    subTopic: "telemetry", topic: "hydro/GH1/telemetry", path: "ph",
  }),
  legacyWidget({
    id: "o2", type: "switch", title: "Pompa Dosing Nutrisi A", group: "GH1", groupTopic: true,
    subTopic: "telemetry", topic: "hydro/GH1/telemetry", path: "pumpNutrientA",
    pubSubTopic: "cmd/pump/nutrient_a", pubTopic: "hydro/GH1/cmd/pump/nutrient_a",
    pubPayloadOn: "ON", pubPayloadOff: "OFF",
  }),
  legacyWidget({
    id: "o3", type: "switch", title: "Pompa Dosing Nutrisi A", group: "GH2", groupTopic: true,
    subTopic: "telemetry", topic: "hydro/GH2/telemetry", path: "pumpNutrientA",
    pubSubTopic: "cmd/pump/nutrient_a", pubTopic: "hydro/GH2/cmd/pump/nutrient_a",
    pubPayloadOn: "ON", pubPayloadOff: "OFF",
  }),
  // Dua tombol mode lama (AUTO/MANUAL) — harus hilang.
  legacyWidget({
    id: "o4", type: "button", title: "Mode AUTO", group: "GH1", groupTopic: true,
    subTopic: "status", topic: "hydro/GH1/status", path: "mode",
    pubSubTopic: "cmd/mode", pubTopic: "hydro/GH1/cmd/mode", pubPayload: "AUTO",
  }),
  legacyWidget({
    id: "o5", type: "button", title: "Mode MANUAL", group: "GH1", groupTopic: true,
    subTopic: "status", topic: "hydro/GH1/status", path: "mode",
    pubSubTopic: "cmd/mode", pubTopic: "hydro/GH1/cmd/mode", pubPayload: "MANUAL",
  }),
  // Widget status lama (mode/alarmReason/uptime/rssi) + availability.
  legacyWidget({
    id: "o6", type: "text", title: "Mode Operasi", group: "GH1", groupTopic: true,
    subTopic: "status", topic: "hydro/GH1/status", path: "mode",
  }),
  legacyWidget({
    id: "o7", type: "text", title: "Alarm", group: "GH1", groupTopic: true,
    subTopic: "status", topic: "hydro/GH1/status", path: "alarmReason",
  }),
  legacyWidget({
    id: "o8", type: "number", title: "Uptime", group: "GH1", groupTopic: true,
    subTopic: "status", topic: "hydro/GH1/status", path: "uptime",
  }),
  legacyWidget({
    id: "o9", type: "number", title: "Sinyal WiFi", group: "GH1", groupTopic: true,
    subTopic: "status", topic: "hydro/GH1/status", path: "rssi",
  }),
  legacyWidget({
    id: "o10", type: "text", title: "Koneksi", group: "GH1", groupTopic: true,
    subTopic: "availability", topic: "hydro/GH1/availability", path: "",
  }),
  // Sensor mati yang tidak ada di firmware.
  legacyWidget({
    id: "o11", type: "number", title: "Air Humidity", group: "GH1", groupTopic: true,
    subTopic: "telemetry", topic: "hydro/GH1/telemetry", path: "humidity",
  }),
  legacyWidget({
    id: "o12", type: "gauge", title: "EC / TDS", group: "Nutrisi", groupTopic: false,
    topic: "hydro/telemetry", path: "ec",
  }),
];

const settings = {
  simMode: false, groups: ["GH1", "GH2", "Nutrisi"], collapsedGroups: [],
  groupTopics: { GH1: "hydro/GH1", GH2: "hydro/GH2", Nutrisi: "hydro" },
  groupDescs: {}, firmwareContractAdded: false, ghContractAdded: true,
};
let migrated = Store.migrateFirmwareContract(legacy, settings);
Store.resolveGroupTopics(migrated, settings);

/* Grup tidak lagi dipaksa jadi satu — tiap grup punya main topic sendiri. */
check("migrasi: grup tetap terpisah",
  settings.groups, ["GH1", "GH2", "Nutrisi"]);
check("migrasi: main topic grup tetap",
  settings.groupTopics, { GH1: "hydro/GH1", GH2: "hydro/GH2", Nutrisi: "hydro" });
check("migrasi: tombol mode lama hilang",
  migrated.filter((w) => w.title === "Mode AUTO" || w.title === "Mode MANUAL").length, 0);
check("migrasi: sensor mati dibuang",
  migrated.filter((w) => w.path === "humidity" || w.path === "ec").length, 0);
/* Tiap grup dapat satu switch mode + satu widget system. */
check("migrasi: tepat satu switch mode per grup",
  migrated.filter((w) => w.modeSwitch === true).length, 3);
check("migrasi: switch mode GH1 publish",
  migrated.find((w) => w.modeSwitch === true && w.group === "GH1").pubTopic, "hydro/GH1/cmd/mode");
check("migrasi: switch mode GH2 publish",
  migrated.find((w) => w.modeSwitch === true && w.group === "GH2").pubTopic, "hydro/GH2/cmd/mode");
const migratedMode = migrated.find((w) => w.modeSwitch === true && w.group === "GH1");
check("migrasi: switch mode payload", [migratedMode.pubPayloadOn, migratedMode.pubPayloadOff], ["MANUAL", "AUTO"]);
check("migrasi: switch mode topic baca", migratedMode.topic, "hydro/GH1/status");
check("migrasi: switch mode path", migratedMode.path, "mode");
check("migrasi: widget system consolidated ada",
  migrated.some((w) => w.type === "system" && w.group === "GH1"), true);
check("migrasi: widget warning per-field dibuang",
  migrated.some((w) => w.path === "warningReason"), false);
check("migrasi: tombol Clear Alarm bukan widget",
  migrated.some((w) => w.type === "button" && w.pubSubTopic === "cmd/alarm_clear"), false);
check("migrasi: pompa GH1 topic",
  migrated.filter((w) => w.group === "GH1" && w.type === "switch" && !w.modeSwitch)
    .map((w) => w.pubTopic).sort(),
  ["hydro/GH1/cmd/pump/nutrient_a", "hydro/GH1/cmd/pump/nutrient_b",
   "hydro/GH1/cmd/pump/ph_down", "hydro/GH1/cmd/pump/ph_up"]);
check("migrasi: tanpa duplikat pompa GH1",
  migrated.filter((w) => w.path === "pumpNutrientA" && w.group === "GH1").length, 1);
check("migrasi: pompa GH2 tetap topiknya sendiri",
  migrated.find((w) => w.path === "pumpNutrientA" && w.group === "GH2").pubTopic,
  "hydro/GH2/cmd/pump/nutrient_a");

/* ── 10. Migrasi idempoten ──────────────────────────────────── */
const snap = (list) => JSON.stringify(list.map((w) =>
  [w.id, w.group, w.path, w.title, w.subTopic, w.pubSubTopic, w.pubTopic,
   w.pubPayloadOn, w.pubPayloadOff, w.modeSwitch, w.officialStatus]));
const before = snap(migrated);
migrated = Store.migrateFirmwareContract(migrated, settings);
Store.resolveGroupTopics(migrated, settings);
check("migrasi idempoten", snap(migrated), before);
check("migrasi idempoten: jumlah widget tetap", migrated.length,
  migrated.filter((w) => w.id).length);
check("migrasi idempoten: tetap satu switch mode per grup",
  migrated.filter((w) => w.modeSwitch === true).length, 3);

/* ── 11. Flag migrasi default false ─────────────────────────── */
check("flag firmwareContractAdded default false", AppConfig.DEFAULT_SETTINGS.firmwareContractAdded, false);
check("flag headerStatusContractAdded default false", AppConfig.DEFAULT_SETTINGS.headerStatusContractAdded, false);
check("flag multiPanelGroupsAdded default false", AppConfig.DEFAULT_SETTINGS.multiPanelGroupsAdded, false);

/* ── 11b. Migrasi layout header (status lama -> widget system) ─ */
const headerLegacy = [
  Store.normalizeWidget({
    id: "h1", type: "text", title: "Status Sistem", group: "PANEL1", groupTopic: true,
    subTopic: "status", topic: MAIN.PANEL1 + "/status", path: "status",
  }),
  Store.normalizeWidget({
    id: "h2", type: "text", title: "Alarm", group: "PANEL1", groupTopic: true,
    subTopic: "status", topic: MAIN.PANEL1 + "/status", path: "alarmReason",
  }),
  Store.normalizeWidget({
    id: "h3", type: "number", title: "Uptime", group: "PANEL1", groupTopic: true,
    subTopic: "status", topic: MAIN.PANEL1 + "/status", path: "uptime",
  }),
  Store.normalizeWidget({
    id: "h4", type: "text", title: "Koneksi", group: "PANEL1", groupTopic: true,
    subTopic: "availability", topic: MAIN.PANEL1 + "/availability", path: "",
  }),
  Store.normalizeWidget({
    id: "h5", type: "button", title: "Clear Alarm", group: "PANEL1", groupTopic: true,
    subTopic: "status", topic: MAIN.PANEL1 + "/status", path: "",
    pubSubTopic: "cmd/alarm_clear", pubTopic: MAIN.PANEL1 + "/cmd/alarm_clear", pubPayload: "1",
  }),
];
const headerSettings = {
  simMode: false, groups: ["PANEL1"], collapsedGroups: [],
  groupTopics: { PANEL1: MAIN.PANEL1 }, headerStatusContractAdded: false,
};
let headerMigrated = Store.migrateHeaderStatusContract(headerLegacy, headerSettings);
check("migrasi header: widget status lama dibuang",
  headerMigrated.filter((w) => ["status", "alarmReason", "uptime"].indexOf(w.path) >= 0).length, 0);
check("migrasi header: tombol Clear Alarm dibuang",
  headerMigrated.filter((w) => w.type === "button").length, 0);
check("migrasi header: satu widget system",
  headerMigrated.filter((w) => w.type === "system").length, 1);
const hdrSys = headerMigrated.find((w) => w.type === "system");
check("migrasi header: widget system topic status", hdrSys.topic, MAIN.PANEL1 + "/status");
check("migrasi header: widget system topic availability", hdrSys.availabilityTopic, MAIN.PANEL1 + "/availability");
check("migrasi header: flag di-set", headerSettings.headerStatusContractAdded, true);
const headerBefore = JSON.stringify(headerMigrated.map((w) => [w.id, w.type, w.topic, w.availabilityTopic]));
headerMigrated = Store.migrateHeaderStatusContract(headerMigrated, headerSettings);
check("migrasi header idempoten",
  JSON.stringify(headerMigrated.map((w) => [w.id, w.type, w.topic, w.availabilityTopic])), headerBefore);
check("migrasi header idempoten: tetap satu widget system",
  headerMigrated.filter((w) => w.type === "system").length, 1);

/* ── 12. Kontrak propagasi ambang runtime ke ESP32 ──────────── */
check("sub topic ambang", AppConfig.GH_SUB_THRESHOLDS, "cmd/thresholds");
check("mapping sensor ambang", AppConfig.GH_THRESHOLD_SENSORS, {
  ph: "ph", tds: "tds", temperature: "temperature", waterLevel: "waterLevel",
});
check("hanya empat sensor yang dipropagasikan",
  Object.keys(AppConfig.GH_THRESHOLD_SENSORS).length, 4);

/* Default ambang dashboard harus sama dengan fallback firmware (config.h
   DEF_PH_WARN, DEF_TDS_WARN, ...). */
check("default ambang pH", AppConfig.GH_THRESHOLD_DEFAULTS.ph,
  { warn: 7, crit: 8, warnLow: 5.5, critLow: 5.0 });
check("default ambang TDS", AppConfig.GH_THRESHOLD_DEFAULTS.tds,
  { warn: 1200, crit: 1500, warnLow: 500, critLow: 300 });
check("default ambang suhu", AppConfig.GH_THRESHOLD_DEFAULTS.temperature,
  { warn: 30, crit: 40, warnLow: 18, critLow: 12 });
check("default ambang level air (persen)", AppConfig.GH_THRESHOLD_DEFAULTS.waterLevel,
  { warn: 85, crit: 95, warnLow: 30, critLow: 20 });

/* Widget sensor default harus memakai zona yang sama persis, di tiap panel. */
Object.keys(AppConfig.GH_THRESHOLD_SENSORS).forEach(function (path) {
  const key = AppConfig.GH_THRESHOLD_SENSORS[path];
  PANELS.forEach(function (group) {
    const w = defaults.find((x) => x.group === group && x.path === path);
    check("zona widget " + group + " " + path + " = default ambang", w.zones,
      AppConfig.GH_THRESHOLD_DEFAULTS[key]);
  });
});

console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
process.exit(fails === 0 ? 0 : 1);
