/* Layer persistensi localStorage. Semua akses dibungkus try/catch agar
   dashboard tetap berjalan di mode privat / storage disabled. */
window.Store = (function () {
  const {
    STORAGE, DEFAULT_BROKER, DEFAULT_SETTINGS, DEFAULT_WIDGETS,
    DEFAULT_GROUPS, DEFAULT_GROUP_TOPICS, LEGACY_DEFAULT_WIDGETS, LEGACY_GROUPS,
  } = window.AppConfig;

  let persistWarned = false;

  function warnNoPersist() {
    if (persistWarned) return;
    persistWarned = true;
    console.warn("[store] localStorage tidak tersedia — konfigurasi hanya disimpan di memori.");
    if (window.App && App.toast) {
      App.toast("Penyimpanan browser tidak aktif: konfigurasi tidak akan tersimpan.", "warn");
    }
  }

  function readRaw(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (err) {
      warnNoPersist();
      return null;
    }
  }

  function writeRaw(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (err) {
      warnNoPersist();
      return false;
    }
  }

  function readJSON(key, fallback) {
    const raw = readRaw(key);
    if (raw === null) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (err) {
      // Simpan salinan data rusak sebelum menimpa, supaya bisa diperiksa manual.
      try {
        window.localStorage.setItem(STORAGE.corrupt, raw);
      } catch (e) { /* ignore */ }
      console.warn(`[store] "${key}" rusak, memakai default.`);
      return fallback;
    }
  }

  function writeJSON(key, value) {
    return writeRaw(key, JSON.stringify(value));
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  /* ── Widgets ──────────────────────────────────────────────── */

  function loadWidgets() {
    const stored = readJSON(STORAGE.widgets, null);
    // null = belum pernah disimpan -> pakai default.
    // Array kosong = pengguna sengaja menghapus semua widget -> tetap kosong.
    if (!Array.isArray(stored)) {
      return clone(DEFAULT_WIDGETS).map(normalizeWidget);
    }
    return stored.map(normalizeWidget);
  }

  function saveWidgets(widgets) {
    return writeJSON(STORAGE.widgets, widgets);
  }

  function resetWidgets() {
    const fresh = clone(DEFAULT_WIDGETS).map(normalizeWidget);
    saveWidgets(fresh);
    return fresh;
  }

  /* ── Broker ───────────────────────────────────────────────── */

  function loadBroker() {
    const stored = readJSON(STORAGE.broker, null);
    const broker = Object.assign({}, DEFAULT_BROKER, stored || {});
    broker.port = Number(broker.port) || DEFAULT_BROKER.port;
    broker.host = broker.host || DEFAULT_BROKER.host;
    broker.path = broker.path || DEFAULT_BROKER.path;
    broker.secure = Boolean(broker.secure);
    broker.preset = matchPreset(broker);
    return broker;
  }

  /* Cocokkan konfigurasi tersimpan dengan salah satu preset bawaan. */
  function matchPreset(broker) {
    const presets = window.AppConfig.BROKER_PRESETS || {};
    for (const name of Object.keys(presets)) {
      const p = presets[name];
      if (p.host === broker.host && p.port === broker.port && p.path === broker.path) {
        return name;
      }
    }
    return "custom";
  }

  function saveBroker(broker) {
    return writeJSON(STORAGE.broker, broker);
  }

  /* ── Settings ─────────────────────────────────────────────── */

  function loadSettings() {
    const stored = readJSON(STORAGE.settings, null);
    const settings = Object.assign({}, DEFAULT_SETTINGS, stored || {});
    settings.version = window.AppConfig.SETTINGS_VERSION;
    settings.simMode = Boolean(settings.simMode);
    settings.switchAdded = Boolean(settings.switchAdded);
    settings.lowerZonesAdded = Boolean(settings.lowerZonesAdded);
    settings.waterAdded = Boolean(settings.waterAdded);
    settings.groupsAdded = Boolean(settings.groupsAdded);
    settings.groupTopicsAdded = Boolean(settings.groupTopicsAdded);
    settings.ghTemplateAdded = Boolean(settings.ghTemplateAdded);
    settings.ghTankAdded = Boolean(settings.ghTankAdded);
    settings.groups = Array.isArray(settings.groups)
      ? settings.groups.map((g) => String(g).trim()).filter((g) => g !== "")
      : [];
    settings.collapsedGroups = Array.isArray(settings.collapsedGroups)
      ? settings.collapsedGroups.map((g) => String(g))
      : [];
    settings.groupTopics = normalizeGroupTopics(settings.groupTopics);
    return settings;
  }

  function saveSettings(settings) {
    return writeJSON(STORAGE.settings, settings);
  }

  /* ── Main topic per grup ───────────────────────────────────────
     settings.groupTopics = { "GH1": "hydro/GH1", ... }.
     Widget yang punya groupTopic=true memakai main topic grupnya dan
     hanya menyimpan sub topic-nya, jadi main topic cukup diedit di
     satu tempat (header grup) tanpa menyentuh tiap widget. */

  function normalizeGroupTopics(raw) {
    const map = {};
    if (!raw || typeof raw !== "object") return map;
    Object.keys(raw).forEach((key) => {
      map[String(key)] = String(raw[key] || "").trim();
    });
    return map;
  }

  /* Main topic sebuah grup ("" = grup ini belum punya main topic). */
  function groupMainTopic(settings, group) {
    if (!group) return "";
    const map = (settings && settings.groupTopics) || {};
    return String(map[group] || "").trim();
  }

  /* Rakit topic lengkap dari main topic grup + sub topic. */
  function joinTopic(main, sub) {
    const head = String(main || "").trim().replace(/\/+$/, "");
    const tail = String(sub || "").trim().replace(/^\/+/, "");
    if (!head) return tail;
    if (!tail) return head;
    return head + "/" + tail;
  }

  /* Hitung ulang topic efektif semua widget yang terikat ke main topic
     grup. Dipanggil setiap kali main topic grup atau sub topic berubah. */
  function resolveGroupTopics(widgets, settings) {
    widgets.forEach((w) => {
      if (!w.groupTopic) return;
      const main = groupMainTopic(settings, w.group);
      w.topic = joinTopic(main, w.subTopic);
      if (w.type === "button" || w.type === "switch") {
        w.pubTopic = joinTopic(main, w.pubSubTopic || "cmd");
      }
    });
    return widgets;
  }

  /* Ubah main topic satu grup. Semua widget di grup itu ikut berubah
     begitu resolveGroupTopics() dijalankan. */
  function setGroupTopic(settings, group, main) {
    if (!group) return false;
    if (!settings.groupTopics) settings.groupTopics = {};
    settings.groupTopics[group] = String(main || "").trim().replace(/\/+$/, "");
    saveSettings(settings);
    return true;
  }

  /* Isi main topic bawaan untuk grup yang belum punya. */
  function migrateGroupTopics(settings) {
    if (settings.groupTopicsAdded) return settings;
    const map = Object.assign({}, settings.groupTopics || {});
    (settings.groups || []).forEach((group) => {
      if (map[group] === undefined) {
        map[group] = DEFAULT_GROUP_TOPICS[group] !== undefined ? DEFAULT_GROUP_TOPICS[group] : "";
      }
    });
    settings.groupTopics = map;
    settings.groupTopicsAdded = true;
    saveSettings(settings);
    return settings;
  }

  /* ── Migrasi layout lama ───────────────────────────────────────
     Instalasi lama (5 grup: Kondisi Air/Nutrisi/Tangki/Kontrol/Device)
     dilacak lewat flag supaya widget/grup/zona yang dihapus pengguna
     tidak muncul lagi di reload berikutnya. */

  /* Widget switch belum ada di layout lama — tambahkan sekali saja,
     lalu tandai supaya tidak muncul lagi setelah pengguna menghapusnya.
     Hanya untuk layout lama; template GH sudah punya switch. */
  function migrateSwitchWidget(widgets, settings) {
    if (settings.switchAdded) return widgets;
    if (isLegacyLayout(widgets)) {
      const hasSwitch = widgets.some((w) => w.type === "switch");
      if (!hasSwitch) {
        const def = LEGACY_DEFAULT_WIDGETS.find((w) => w.type === "switch");
        if (def) widgets.push(normalizeWidget(Object.assign({}, def, { id: makeId() })));
      }
    }
    settings.switchAdded = true;
    saveSettings(settings);
    return widgets;
  }

  /* Widget tangki air belum ada di layout lama — tambahkan sekali saja,
     lalu tandai supaya tidak muncul lagi setelah pengguna menghapusnya.
     Hanya untuk layout lama; template GH tidak memuat tangki. */
  function migrateWaterWidget(widgets, settings) {
    if (settings.waterAdded) return widgets;
    if (isLegacyLayout(widgets)) {
      const hasWater = widgets.some((w) => w.type === "water");
      if (!hasWater) {
        const def = LEGACY_DEFAULT_WIDGETS.find((w) => w.type === "water");
        if (def) widgets.push(normalizeWidget(Object.assign({}, def, { id: makeId() })));
      }
    }
    settings.waterAdded = true;
    saveSettings(settings);
    return widgets;
  }

  /* Widget "Ultrasonic" di template GH versi lama diartikan sebagai jarak
     sensor dalam cm. Sekarang diartikan sebagai level air tangki, jadi
     digantikan widget tangki (persentase isi tangki). Sekali jalan lewat
     settings.ghTankAdded, supaya widget yang dihapus user tidak muncul
     lagi di reload berikutnya. */
  function migrateGhTank(widgets, settings) {
    if (settings.ghTankAdded) return widgets;
    const ref = DEFAULT_WIDGETS.find((d) => d.path === "waterLevel");
    let changed = false;
    widgets.forEach((w) => {
      if (w.path !== "ultrasonic") return;
      if (w.type !== "gauge" && w.type !== "number") return;
      if (!w.groupTopic || !ref) return;
      w.type = ref.type;
      w.title = ref.title;
      w.path = ref.path;
      w.unit = ref.unit;
      w.decimals = ref.decimals;
      w.min = ref.min;
      w.max = ref.max;
      w.zones = Object.assign({}, ref.zones);
      w.color = ref.color;
      changed = true;
    });
    settings.ghTankAdded = true;
    saveSettings(settings);
    if (changed) saveWidgets(widgets);
    return widgets;
  }

  /* Layout lama = punya grup lama, atau widget dengan topic hydro/telemetry. */
  function isLegacyLayout(widgets) {
    return widgets.some((w) => LEGACY_GROUPS.indexOf(w.group) >= 0) ||
      widgets.some((w) =>
        LEGACY_DEFAULT_WIDGETS.some((d) => d.path === w.path && d.topic === w.topic)
      );
  }

  /* Instalasi lama yang layout-nya masih persis bawaan lama diganti
     template GH sekali saja. Layout yang sudah dikustomisasi user
     tidak disentuh. */
  function migrateGhTemplate(widgets, settings) {
    if (settings.ghTemplateAdded) return widgets;
    settings.ghTemplateAdded = true;

    if (!isLegacyLayout(widgets)) {
      saveSettings(settings);
      return widgets;
    }

    const untouched =
      widgets.length === LEGACY_DEFAULT_WIDGETS.length &&
      widgets.every((w) =>
        LEGACY_DEFAULT_WIDGETS.some(
          (d) =>
            d.path === w.path &&
            d.topic === w.topic &&
            d.title === w.title &&
            (!w.group || d.group === w.group)
        )
      );

    if (!untouched) {
      saveSettings(settings);
      return widgets;
    }

    const fresh = clone(DEFAULT_WIDGETS).map(normalizeWidget);
    settings.groups = DEFAULT_GROUPS.slice();
    settings.collapsedGroups = [];
    settings.groupTopics = clone(DEFAULT_GROUP_TOPICS);
    settings.groupTopicsAdded = true;
    saveSettings(settings);
    saveWidgets(fresh);
    return fresh;
  }

  /* Zona boleh berisi batas atas (warn/crit ≥) saja, batas bawah
     (warnLow/critLow ≤) saja, atau keduanya. Setiap pasangan harus
     lengkap — setengah terisi dianggap tidak valid. */
  function num(value) {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function normalizeZones(raw) {
    if (!raw || typeof raw !== "object") return null;
    const zones = {};

    const warn = num(raw.warn);
    const crit = num(raw.crit);
    if (warn !== null || crit !== null) {
      if (warn === null || crit === null) return null;
      zones.warn = warn;
      zones.crit = crit;
    }

    const warnLow = num(raw.warnLow);
    const critLow = num(raw.critLow);
    if (warnLow !== null || critLow !== null) {
      if (warnLow === null || critLow === null) return null;
      zones.warnLow = warnLow;
      zones.critLow = critLow;
    }
    return Object.keys(zones).length ? zones : null;
  }

  /* Widget lama dibuat sebelum zona bawah (≤) ada, dan beberapa widget
     bawaan (Water Temperature, TDS) belum punya zona sama sekali.
     Ambil zona dari widget bawaan dengan path sama. Dijalankan sekali
     saja lewat settings.lowerZonesAdded, jadi zona yang dihapus user
     tidak muncul lagi di reload berikutnya. */
  function migrateLowerZones(widgets, settings) {
    if (settings.lowerZonesAdded) return widgets;
    let changed = false;
    widgets.forEach((w) => {
      const ref =
        DEFAULT_WIDGETS.find((d) => d.path === w.path && d.topic === w.topic && d.zones) ||
        legacyZoneRef(w.path);
      if (!ref) return;
      if (!w.zones) {
        w.zones = Object.assign({}, ref);
        changed = true;
        return;
      }
      if (w.zones.warnLow !== undefined) return;
      if (ref.warnLow === undefined) return;
      if (w.zones.warn !== undefined && ref.warnLow >= w.zones.warn) return;
      w.zones.warnLow = ref.warnLow;
      w.zones.critLow = ref.critLow;
      changed = true;
    });
    settings.lowerZonesAdded = true;
    saveSettings(settings);
    if (changed) saveWidgets(widgets);
    return widgets;
  }

  /* Zona bawaan untuk path widget lama. */
  function legacyZoneRef(path) {
    const zone = (window.AppConfig.LEGACY_ZONE_BY_PATH || {})[path];
    return zone || null;
  }

  /* ── Grup widget ────────────────────────────────────────────── */

  /* Widget lama belum punya konsep grup — kelompokkan sekali saja lewat
     settings.groupsAdded, supaya grup yang dihapus pengguna tidak muncul
     lagi di reload berikutnya. Widget buatan sendiri tetap tanpa grup. */
  function migrateGroups(widgets, settings) {
    if (settings.groupsAdded) return widgets;
    const legacy = isLegacyLayout(widgets);
    widgets.forEach((w) => {
      if (w.group) return;
      const ref = legacy
        ? LEGACY_DEFAULT_WIDGETS.find(
            (d) => d.path === w.path && d.topic === w.topic && d.group
          )
        : DEFAULT_WIDGETS.find((d) => d.path === w.path && d.topic === w.topic && d.group);
      if (ref) w.group = ref.group;
    });
    settings.groups = legacy ? LEGACY_GROUPS.slice() : DEFAULT_GROUPS.slice();
    settings.groupsAdded = true;
    saveSettings(settings);
    saveWidgets(widgets);
    return widgets;
  }

  /* Tambah grup baru ke daftar (dipakai tombol "+ Grup" dan editor). */
  function addGroup(settings, name) {
    const clean = String(name || "").trim();
    if (!clean) return false;
    if (!Array.isArray(settings.groups)) settings.groups = [];
    if (settings.groups.includes(clean)) return false;
    settings.groups.push(clean);
    saveSettings(settings);
    return true;
  }

  /* Ganti nama grup — main topic ikut terbawa. */
  function renameGroup(settings, oldName, newName) {
    if (!settings.groupTopics) settings.groupTopics = {};
    if (settings.groupTopics[oldName] !== undefined) {
      settings.groupTopics[newName] = settings.groupTopics[oldName];
      delete settings.groupTopics[oldName];
    }
    saveSettings(settings);
  }

  /* Hapus grup — main topic ikut terhapus. */
  function removeGroup(settings, name) {
    if (settings.groupTopics) delete settings.groupTopics[name];
    saveSettings(settings);
  }

  /* Urutan tampilan grup: daftar settings.groups dulu, lalu grup yang dipakai
     widget tapi belum terdaftar, dan "tanpa grup" selalu di akhir. */
  function groupOrder(widgets, settings) {
    const order = [];
    const push = (name) => {
      if (name && !order.includes(name)) order.push(name);
    };
    (settings.groups || []).forEach(push);
    widgets.forEach((w) => push(w.group));
    order.push("");
    return order;
  }

  /* Peta nama grup -> widget di dalam grup itu ("" = tanpa grup). */
  function widgetsByGroup(widgets, settings) {
    const map = new Map();
    groupOrder(widgets, settings).forEach((name) => map.set(name, []));
    widgets.forEach((w) => {
      const key = w.group || "";
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(w);
    });
    return map;
  }

  /* ── Normalisasi widget ───────────────────────────────────── */

  function normalizeWidget(raw) {
    const w = Object.assign({}, raw);
    w.id = raw.id || makeId();
    w.type = window.AppConfig.WIDGET_TYPES.includes(raw.type) ? raw.type : "number";
    w.title = String(raw.title || "Widget");
    w.group = String(raw.group || "").trim();
    w.topic = String(raw.topic || "");
    w.path = String(raw.path || "");
    w.unit = String(raw.unit || "");
    w.decimals = clamp(Number(raw.decimals) || 0, 0, 4);
    w.min = Number(raw.min) || 0;
    w.max = Number.isFinite(Number(raw.max)) ? Number(raw.max) : 100;
    if (w.max <= w.min) w.max = w.min + 1;
    w.zones = normalizeZones(raw.zones);
    w.color = /^#[0-9a-fA-F]{6}$/.test(raw.color || "") ? raw.color : "#2DD4BF";
    w.staleMs = clamp(Number(raw.staleMs) || 30000, 1000, 3600000);
    /* Topic yang diikat ke main topic grup: simpan sub topic saja,
       topic lengkap dihitung ulang dari main topic grup. */
    w.groupTopic = raw.groupTopic === true;
    w.subTopic = String(raw.subTopic || "");
    w.pubSubTopic = String(raw.pubSubTopic || "");
    w.pubTopic = String(raw.pubTopic || "");
    w.pubPayload = String(raw.pubPayload || "");
    w.pubPayloadOn = String(raw.pubPayloadOn || "");
    w.pubPayloadOff = String(raw.pubPayloadOff || "");
    w.payloadMode = raw.payloadMode === "template" ? "template" : "fixed";
    w.label = String(raw.label || w.title);

    // Nilai runtime (tidak dipersistensi)
    w.lastValue = undefined;
    w.lastSeen = 0;
    w.state = "no-data";
    w.switchOn = false;
    return w;
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function makeId() {
    return "w_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  /* ── Export / import ──────────────────────────────────────── */

  function exportConfig(widgets, broker, settings) {
    return {
      app: "Hydroponic Automation System — BPVP x Faperta Unmul",
      version: window.AppConfig.SETTINGS_VERSION,
      exportedAt: new Date().toISOString(),
      broker: broker,
      groups: settings && Array.isArray(settings.groups) ? settings.groups.slice() : [],
      groupTopics:
        settings && settings.groupTopics ? clone(settings.groupTopics) : {},
      widgets: widgets.map(function (w) {
        const copy = Object.assign({}, w);
        delete copy.lastValue;
        delete copy.lastSeen;
        delete copy.state;
        return copy;
      }),
    };
  }

  function importConfig(raw) {
    let data = raw;
    if (typeof raw === "string") {
      try {
        data = JSON.parse(raw);
      } catch (err) {
        throw new Error("File bukan JSON yang valid.");
      }
    }
    if (!data || typeof data !== "object") {
      throw new Error("Struktur file tidak dikenali.");
    }
    if (!Array.isArray(data.widgets)) {
      throw new Error("File tidak berisi daftar widget.");
    }
    if (data.version !== undefined && Number(data.version) > window.AppConfig.SETTINGS_VERSION) {
      throw new Error("Versi file lebih baru dari dashboard ini.");
    }
    return {
      broker: data.broker && typeof data.broker === "object" ? data.broker : loadBroker(),
      groups: Array.isArray(data.groups)
        ? data.groups.map((g) => String(g).trim()).filter((g) => g !== "")
        : [],
      groupTopics: normalizeGroupTopics(data.groupTopics),
      widgets: data.widgets.map(normalizeWidget),
    };
  }

  return {
    loadWidgets: loadWidgets,
    saveWidgets: saveWidgets,
    resetWidgets: resetWidgets,
    loadBroker: loadBroker,
    saveBroker: saveBroker,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    migrateSwitchWidget: migrateSwitchWidget,
    migrateLowerZones: migrateLowerZones,
    migrateWaterWidget: migrateWaterWidget,
    migrateGhTank: migrateGhTank,
    migrateGroups: migrateGroups,
    migrateGhTemplate: migrateGhTemplate,
    migrateGroupTopics: migrateGroupTopics,
    addGroup: addGroup,
    renameGroup: renameGroup,
    removeGroup: removeGroup,
    groupOrder: groupOrder,
    widgetsByGroup: widgetsByGroup,
    groupMainTopic: groupMainTopic,
    joinTopic: joinTopic,
    resolveGroupTopics: resolveGroupTopics,
    setGroupTopic: setGroupTopic,
    exportConfig: exportConfig,
    importConfig: importConfig,
    normalizeWidget: normalizeWidget,
    makeId: makeId,
  };
})();
