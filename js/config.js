/* Konstanta global dashboard hydroponik. */

/* ── Template default: 4 grup GH ──────────────────────────────────
   Tiap grup (greenhouse) punya 8 widget: 4 sensor (pH, TDS,
   temperature, level air tangki) + 4 switch pompa dosing. Topik
   lengkap tiap widget = main topic grup + "/" + sub topic widget,
   jadi main topic bisa diedit per grup tanpa menyentuh tiap widget. */
const GH_GROUP_NAMES = ["GH1", "GH2", "GH3", "GH4"];

const GH_MAIN_TOPICS = {
  GH1: "hydro/GH1",
  GH2: "hydro/GH2",
  GH3: "hydro/GH3",
  GH4: "hydro/GH4",
};

/* Sub topic default: sensor & status switch baca dari telemetry,
   switch publish perintah ke cmd. */
const GH_SUB_TELEMETRY = "telemetry";
const GH_SUB_CMD = "cmd";

function buildGhTemplateWidgets() {
  const sensors = [
    {
      type: "gauge",
      title: "pH Level",
      path: "ph",
      unit: "pH",
      decimals: 2,
      min: 0,
      max: 14,
      zones: { warn: 7, crit: 8, warnLow: 5.5, critLow: 5.0 },
      color: "#38BDF8",
    },
    {
      type: "gauge",
      title: "TDS",
      path: "tds",
      unit: "ppm",
      decimals: 0,
      min: 0,
      max: 2000,
      zones: { warn: 1200, crit: 1500, warnLow: 500, critLow: 300 },
      color: "#38BDF8",
    },
    {
      type: "gauge",
      title: "Temperature",
      path: "temperature",
      unit: "°C",
      decimals: 1,
      min: 0,
      max: 50,
      zones: { warn: 30, crit: 40, warnLow: 18, critLow: 12 },
      color: "#2DD4BF",
    },
    {
      /* Sensor ultrasonic di atas tangki: yang diukur level air tangki,
         bukan jarak dalam cm. Ditampilkan sebagai tangki (persentase isi). */
      type: "water",
      title: "Level Air Tangki",
      path: "waterLevel",
      unit: "%",
      decimals: 0,
      min: 0,
      max: 100,
      zones: { warn: 85, crit: 95, warnLow: 30, critLow: 20 },
      color: "#38BDF8",
    },
  ];

  const switches = [
    { title: "Pompa Dosing Nutrisi A", path: "pumpNutrientA", cmd: "NUTRIENT_A" },
    { title: "Pompa Dosing Nutrisi B", path: "pumpNutrientB", cmd: "NUTRIENT_B" },
    { title: "Pompa Dosing pH A", path: "pumpPhA", cmd: "PH_A" },
    { title: "Pompa Dosing pH B", path: "pumpPhB", cmd: "PH_B" },
  ];

  const widgets = [];

  GH_GROUP_NAMES.forEach(function (group) {
    const main = GH_MAIN_TOPICS[group];
    const topic = main + "/" + GH_SUB_TELEMETRY;
    const pubTopic = main + "/" + GH_SUB_CMD;

    sensors.forEach(function (sensor) {
      widgets.push(
        Object.assign(
          {
            group: group,
            groupTopic: true,
            subTopic: GH_SUB_TELEMETRY,
            topic: topic,
            pubSubTopic: "",
            pubTopic: "",
            unit: "",
            decimals: 0,
            min: 0,
            max: 100,
            zones: null,
            color: "#2DD4BF",
            staleMs: 30000,
          },
          sensor
        )
      );
    });

    switches.forEach(function (sw) {
      widgets.push({
        type: "switch",
        title: sw.title,
        group: group,
        groupTopic: true,
        subTopic: GH_SUB_TELEMETRY,
        topic: topic,
        pubSubTopic: GH_SUB_CMD,
        pubTopic: pubTopic,
        path: sw.path,
        unit: "",
        decimals: 0,
        min: 0,
        max: 100,
        zones: null,
        color: "#FBBF24",
        staleMs: 30000,
        pubPayloadOn: '{"cmd":"' + sw.cmd + '_ON"}',
        pubPayloadOff: '{"cmd":"' + sw.cmd + '_OFF"}',
        payloadMode: "fixed",
        label: sw.title,
      });
    });
  });

  return widgets;
}

/* ── Layout lama (sebelum template GH) ───────────────────────────
   Dipakai hanya untuk memigrasi instalasi lama: widget yang dihapus
   pengguna tidak boleh muncul lagi, dan zona bawah (≤) widget lama
   tetap diisi. Bukan template default. */
const LEGACY_GROUP_NAMES = ["Kondisi Air", "Nutrisi", "Tangki", "Kontrol", "Device"];

const LEGACY_DEFAULT_WIDGETS = [
  {
    type: "gauge",
    title: "Air Temperature",
    group: "Kondisi Air",
    topic: "hydro/telemetry",
    path: "temperature",
    unit: "°C",
    decimals: 1,
    min: 0,
    max: 50,
    zones: { warn: 30, crit: 40, warnLow: 18, critLow: 12 },
    color: "#2DD4BF",
    staleMs: 30000,
  },
  {
    type: "number",
    title: "Air Humidity",
    group: "Kondisi Air",
    topic: "hydro/telemetry",
    path: "humidity",
    unit: "%",
    decimals: 1,
    min: 0,
    max: 100,
    zones: { warn: 75, crit: 88, warnLow: 45, critLow: 30 },
    color: "#38BDF8",
    staleMs: 30000,
  },
  {
    type: "number",
    title: "Water Temperature",
    group: "Kondisi Air",
    topic: "hydro/telemetry",
    path: "waterTemp",
    unit: "°C",
    decimals: 1,
    min: 0,
    max: 40,
    zones: { warn: 26, crit: 30, warnLow: 18, critLow: 15 },
    color: "#2DD4BF",
    staleMs: 30000,
  },
  {
    type: "number",
    title: "TDS",
    group: "Kondisi Air",
    topic: "hydro/telemetry",
    path: "tds",
    unit: "ppm",
    decimals: 0,
    min: 0,
    max: 2000,
    zones: { warn: 1200, crit: 1500, warnLow: 500, critLow: 300 },
    color: "#38BDF8",
    staleMs: 30000,
  },
  {
    type: "gauge",
    title: "pH Level",
    group: "Nutrisi",
    topic: "hydro/telemetry",
    path: "ph",
    unit: "pH",
    decimals: 2,
    min: 0,
    max: 14,
    zones: { warn: 7, crit: 8, warnLow: 5.5, critLow: 5.0 },
    color: "#38BDF8",
    staleMs: 30000,
  },
  {
    type: "gauge",
    title: "EC / TDS",
    group: "Nutrisi",
    topic: "hydro/telemetry",
    path: "ec",
    unit: "mS/cm",
    decimals: 2,
    min: 0,
    max: 4,
    zones: { warn: 2.2, crit: 2.8, warnLow: 1.2, critLow: 0.8 },
    color: "#2DD4BF",
    staleMs: 30000,
  },
  {
    type: "water",
    title: "Water Level",
    group: "Tangki",
    topic: "hydro/telemetry",
    path: "waterLevel",
    unit: "%",
    decimals: 0,
    min: 0,
    max: 100,
    zones: { warn: 85, crit: 95, warnLow: 30, critLow: 20 },
    color: "#38BDF8",
    staleMs: 30000,
  },
  {
    type: "button",
    title: "Nutrient Pump",
    group: "Kontrol",
    topic: "hydro/telemetry",
    path: "pump",
    unit: "",
    decimals: 0,
    min: 0,
    max: 100,
    zones: null,
    color: "#FBBF24",
    staleMs: 30000,
    pubTopic: "hydro/cmd",
    pubPayload: '{"device":"ESP32","cmd":"PUMP_ON"}',
    payloadMode: "fixed",
    label: "Nutrient Pump",
  },
  {
    type: "switch",
    title: "Grow Light",
    group: "Kontrol",
    topic: "hydro/telemetry",
    path: "lamp",
    unit: "",
    decimals: 0,
    min: 0,
    max: 100,
    zones: null,
    color: "#FBBF24",
    staleMs: 30000,
    pubTopic: "hydro/cmd",
    pubPayloadOn: '{"device":"ESP32","cmd":"LAMP_ON"}',
    pubPayloadOff: '{"device":"ESP32","cmd":"LAMP_OFF"}',
    payloadMode: "fixed",
    label: "Grow Light",
  },
  {
    type: "text",
    title: "Device ID",
    group: "Device",
    topic: "hydro/telemetry",
    path: "device",
    unit: "",
    decimals: 0,
    min: 0,
    max: 100,
    zones: null,
    color: "#2DD4BF",
    staleMs: 30000,
  },
];

window.AppConfig = {
  STORAGE: {
    widgets: "fap_widgets",
    broker: "fap_broker",
    settings: "fap_settings",
    corrupt: "fap_widgets_corrupt",
  },

  SETTINGS_VERSION: 1,

  LOG_MAX: 200,
  PAYLOAD_PREVIEW_MAX: 300,
  STALE_CHECK_INTERVAL: 1000,
  UI_UPDATE_THROTTLE_MS: 100,
  BUTTON_LOCKOUT_MS: 400,

  DEFAULT_BROKER: {
    preset: "local",
    host: "localhost",
    port: 9001,
    path: "/mqtt",
    clientId: "",
    username: "",
    password: "",
    secure: false,
  },

  /* Pilihan siap pakai. Broker EMQX publik membuka WebSocket di 8083
     (bukan 9001) dan TLS di 8884 — keduanya non-TLS dari browser. */
  BROKER_PRESETS: {
    local: {
      label: "Mosquitto Lokal (localhost:9001)",
      host: "localhost",
      port: 9001,
      path: "/mqtt",
    },
    emqx: {
      label: "EMQX Publik (broker.emqx.io:8083)",
      host: "broker.emqx.io",
      port: 8083,
      path: "/mqtt",
    },
  },

  DEFAULT_SETTINGS: {
    version: 1,
    simMode: false,
    /* Tandai migrasi widget switch sudah dijalankan, supaya widget yang
       dihapus pengguna tidak muncul lagi saat reload berikutnya. */
    switchAdded: false,
    /* Tandai migrasi zona bawah (≤) sudah dijalankan, supaya zona yang
       dihapus pengguna tidak muncul lagi saat reload berikutnya. */
    lowerZonesAdded: false,
    /* Tandai migrasi widget tangki air sudah dijalankan, supaya widget yang
       dihapus pengguna tidak muncul lagi saat reload berikutnya. */
    waterAdded: false,
    /* Tandai migrasi grup sudah dijalankan, supaya grup yang dihapus pengguna
       tidak muncul lagi saat reload berikutnya. */
    groupsAdded: false,
    /* Tandai migrasi main topic per grup sudah dijalankan. */
    groupTopicsAdded: false,
    /* Tandai layout lama sudah diganti template GH (bila masih utuh). */
    ghTemplateAdded: false,
    /* Tandai widget "Ultrasonic" di template GH sudah diganti tangki. */
    ghTankAdded: false,
    /* Daftar grup (urutan tampilan). */
    groups: [],
    /* Grup yang sedang dirapatkan (chevron ke atas). */
    collapsedGroups: [],
    /* Main topic per grup: { "GH1": "hydro/GH1", ... }. */
    groupTopics: {},
  },

  /* Nama grup bawaan, urutan tampil di dashboard. */
  DEFAULT_GROUPS: GH_GROUP_NAMES.slice(),

  /* Main topic bawaan tiap grup — diedit dari header grup. */
  DEFAULT_GROUP_TOPICS: Object.assign({}, GH_MAIN_TOPICS),

  /* Sub topic default per tipe widget (relatif terhadap main topic grup). */
  GH_SUB_TELEMETRY: GH_SUB_TELEMETRY,
  GH_SUB_CMD: GH_SUB_CMD,

  /* Judul untuk widget yang tidak masuk grup mana pun. */
  UNGROUPED_TITLE: "Tanpa Grup",

  /* Topic default tempat data ESP32 dikirim. */
  DEFAULT_TOPIC: "hydro/telemetry",
  DEFAULT_CMD_TOPIC: "hydro/cmd",

  WIDGET_TYPES: ["gauge", "number", "text", "button", "switch", "water"],

  /* Widget bawaan — 4 grup GH x 8 widget. */
  DEFAULT_WIDGETS: buildGhTemplateWidgets(),

  /* Layout lama — hanya untuk migrasi instalasi lama. */
  LEGACY_GROUPS: LEGACY_GROUP_NAMES.slice(),
  LEGACY_DEFAULT_WIDGETS: LEGACY_DEFAULT_WIDGETS,

  /* Zona default untuk migrasi widget lama (bukan dipakai widget baru). */
  LEGACY_ZONE_BY_PATH: {
    temperature: { warn: 30, crit: 40, warnLow: 18, critLow: 12 },
    tds: { warn: 1200, crit: 1500, warnLow: 500, critLow: 300 },
    ph: { warn: 7, crit: 8, warnLow: 5.5, critLow: 5.0 },
    ec: { warn: 2.2, crit: 2.8, warnLow: 1.2, critLow: 0.8 },
    waterTemp: { warn: 26, crit: 30, warnLow: 18, critLow: 15 },
    waterLevel: { warn: 85, crit: 95, warnLow: 30, critLow: 20 },
    humidity: { warn: 75, crit: 88, warnLow: 45, critLow: 30 },
  },

  /* Nilai awal mode demo: [nilai, min, max, drift]. */
  SIM_FIELDS: {
    temperature: [26.5, 18, 38, 0.35],
    humidity: [68, 40, 95, 1.1],
    ph: [6.2, 4.5, 8.5, 0.05],
    ec: [1.8, 0.4, 3.2, 0.04],
    waterTemp: [24.2, 16, 32, 0.2],
    tds: [860, 300, 1400, 12],
    waterLevel: [72, 0, 100, 0.6],
    ultrasonic: [38, 3, 120, 1.4],
    light: [540, 0, 1000, 25],
    lamp: [0, 0, 1, 0],
    pump: [0, 0, 1, 0],
    pumpNutrientA: [0, 0, 1, 0],
    pumpNutrientB: [0, 0, 1, 0],
    pumpPhA: [0, 0, 1, 0],
    pumpPhB: [0, 0, 1, 0],
  },
};
