// Harness verifikasi zona atas/bawah tanpa browser.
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

/* 1. Default widget punya batas bawah */
const defaults = AppConfig.DEFAULT_WIDGETS;
const temp = defaults.find((w) => w.path === "temperature");
check("default temperature zones", temp.zones, { warn: 30, crit: 40, warnLow: 18, critLow: 12 });

/* 2. Normalisasi: pasangan harus lengkap */
check("zones warn/crit saja", Store.normalizeWidget({ zones: { warn: 30, crit: 40 } }).zones, { warn: 30, crit: 40 });
check("zones bawah saja", Store.normalizeWidget({ zones: { warnLow: 5, critLow: 4 } }).zones, { warnLow: 5, critLow: 4 });
check("zones setengah terisi -> null", Store.normalizeWidget({ zones: { warn: 30 } }).zones, null);
check("zones kosong -> null", Store.normalizeWidget({ zones: {} }).zones, null);
check("zones null -> null", Store.normalizeWidget({ zones: null }).zones, null);

/* 3. Migrasi widget lama */
const legacy = [Store.normalizeWidget({ id: "a", type: "gauge", title: "pH", topic: "hydro/telemetry", path: "ph", min: 0, max: 14, zones: { warn: 7, crit: 8 } })];
const imported = Store.importConfig({ version: 1, widgets: [{ id: "a", type: "gauge", title: "pH Level", topic: "hydro/telemetry", path: "ph", min: 0, max: 14, zones: { warn: 7, crit: 8 } }] });
check("import tanpa migrasi", imported.widgets[0].zones, { warn: 7, crit: 8 });

/* 3b. Migrasi dipanggil eksplisit oleh app.js */
const settings = { simMode: false, lowerZonesAdded: false };
const legacyList = [
  Store.normalizeWidget({ id: "a", type: "gauge", title: "pH Level", topic: "hydro/telemetry", path: "ph", min: 0, max: 14, zones: { warn: 7, crit: 8 } }),
  Store.normalizeWidget({ id: "b", type: "number", title: "Water Temperature", topic: "hydro/telemetry", path: "waterTemp", unit: "C", min: 0, max: 40, zones: null }),
  Store.normalizeWidget({ id: "c", type: "text", title: "Device ID", topic: "hydro/telemetry", path: "device" }),
];
Store.migrateLowerZones(legacyList, settings);
check("migrasi zona bawah pH", legacyList[0].zones, { warn: 7, crit: 8, warnLow: 5.5, critLow: 5 });
check("migrasi zona widget tanpa zona", legacyList[1].zones, { warn: 26, crit: 30, warnLow: 18, critLow: 15 });
check("widget tanpa default zona tetap null", legacyList[2].zones, null);
check("flag migrasi di-set", settings.lowerZonesAdded, true);

/* 3c. Zona yang dihapus user tidak muncul lagi */
const afterDelete = [
  Store.normalizeWidget({ id: "a", type: "gauge", title: "pH Level", topic: "hydro/telemetry", path: "ph", min: 0, max: 14, zones: null }),
];
Store.migrateLowerZones(afterDelete, { simMode: false, lowerZonesAdded: true });
check("zona dihapus tidak dikembalikan", afterDelete[0].zones, null);

/* 4. zoneColor */
function colorOf(path_, value) {
  const w =
    defaults.find((x) => x.path === path_) ||
    AppConfig.LEGACY_DEFAULT_WIDGETS.find((x) => x.path === path_);
  return Widgets.zoneColor(w, value);
}
check("temp normal", colorOf("temperature", 25), "#2DD4BF");
check("temp >= warn", colorOf("temperature", 31), "#FBBF24");
check("temp >= crit", colorOf("temperature", 41), "#F87171");
check("temp <= warnLow", colorOf("temperature", 17), "#FBBF24");
check("temp <= critLow", colorOf("temperature", 11), "#F87171");
check("ph <= warnLow", colorOf("ph", 5.4), "#FBBF24");
check("ph <= critLow", colorOf("ph", 4.9), "#F87171");
check("ph normal", colorOf("ph", 6.2), "#38BDF8");
check("ph >= warn", colorOf("ph", 7.1), "#FBBF24");
check("ec <= critLow", colorOf("ec", 0.7), "#F87171");

/* 5. Band gauge: hitung sudut dari/path (fungsi internal tidak diekspor, cek via aritmetika yang sama) */
const START = 225, TOTAL = 270, MIN = 0, MAX = 50;
function bandFrom(from, to) {
  const pct = (v) => Math.max(0, Math.min(1, (v - MIN) / (MAX - MIN)));
  return [START + pct(from) * TOTAL, START + pct(to) * TOTAL];
}
check("band bawah crit (0..12)", bandFrom(0, 12).map((n) => Math.round(n)), [225, 290]);
check("band bawah warn (12..18)", bandFrom(12, 18).map((n) => Math.round(n)), [290, 322]);

console.log(fails === 0 ? "\nALL PASS" : "\n" + fails + " FAILURES");
process.exit(fails === 0 ? 0 : 1);
