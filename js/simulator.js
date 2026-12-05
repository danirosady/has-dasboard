/* Mode demo: telemetri hydroponik sintetis + simulator ESP32.
   Data dialirkan lewat pipeline yang sama dengan pesan MQTT sungguhan,
   sehingga dashboard tetap demonstrable saat broker atau ESP32 offline.

   Setiap grup GH disimulasikan pada topic-nya sendiri, jadi nilainya
   berbeda-beda antar grup (GH1 tidak sama dengan GH2). */
window.Simulator = (function () {
  const { SIM_FIELDS, DEFAULT_TOPIC } = window.AppConfig;

  let timer = null;
  let tickHandler = function () {};
  let running = false;
  let phase = 0;

  /* Topic yang disimulasikan: [{ topic, index, label }] */
  let sources = [];
  /* state[topic][field] = nilai */
  let state = {};

  /* Offset per grup supaya tiap greenhouse punya karakter berbeda. */
  const GROUP_OFFSETS = {
    temperature: 1.1,
    humidity: 3,
    ph: 0.15,
    ec: 0.1,
    waterTemp: 0.8,
    tds: 45,
    waterLevel: 2,
    ultrasonic: 6,
  };

  function setSources(list) {
    const next = (list || []).filter((s) => s && s.topic);
    sources = next.length
      ? next.map((s, i) => ({
          topic: s.topic,
          index: typeof s.index === "number" ? s.index : i,
          label: s.label || "GH" + (i + 1),
        }))
      : [{ topic: DEFAULT_TOPIC, index: 0, label: "ESP32" }];
    resetState();
  }

  function sourceFor(topic) {
    for (let i = 0; i < sources.length; i++) {
      if (sources[i].topic === topic) return sources[i];
    }
    return sources[0] || null;
  }

  function resetState() {
    state = {};
    sources.forEach((source) => {
      const values = {};
      Object.keys(SIM_FIELDS).forEach((key) => {
        const [base, min, max] = SIM_FIELDS[key];
        const offset = (GROUP_OFFSETS[key] || 0) * source.index;
        values[key] = clamp(base + offset, min, max);
      });
      state[source.topic] = values;
    });
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function buildPayload(source) {
    const values = state[source.topic] || {};
    return {
      device: "ESP32-" + source.label,
      timestamp: Date.now(),
      temperature: round(values.temperature, 1),
      humidity: round(values.humidity, 1),
      ph: round(values.ph, 2),
      ec: round(values.ec, 2),
      waterTemp: round(values.waterTemp, 1),
      tds: Math.round(values.tds),
      waterLevel: round(values.waterLevel, 1),
      ultrasonic: Math.round(values.ultrasonic),
      light: Math.round(values.light),
      lamp: values.lamp ? 1 : 0,
      pump: values.pump ? 1 : 0,
      pumpNutrientA: values.pumpNutrientA ? 1 : 0,
      pumpNutrientB: values.pumpNutrientB ? 1 : 0,
      pumpPhA: values.pumpPhA ? 1 : 0,
      pumpPhB: values.pumpPhB ? 1 : 0,
    };
  }

  function round(n, decimals) {
    const p = Math.pow(10, decimals);
    return Math.round(n * p) / p;
  }

  function walk() {
    sources.forEach((source) => {
      const values = state[source.topic];
      if (!values) return;
      Object.keys(SIM_FIELDS).forEach((key) => {
        const [, min, max, drift] = SIM_FIELDS[key];
        if (key === "pump") return; // dikendalikan tombol
        if (key === "lamp") return; // dikendalikan switch
        if (key === "pumpNutrientA" || key === "pumpNutrientB") return;
        if (key === "pumpPhA" || key === "pumpPhB") return;
        if (key === "light") {
          // Siklus siang/malam: gelombang sinus, bukan random walk
          phase += 0.12;
          const span = max - min;
          values.light = min + span * (0.5 + 0.5 * Math.sin(phase));
          return;
        }
        values[key] += (Math.random() - 0.5) * 2 * drift;
        if (values[key] < min) values[key] = min;
        if (values[key] > max) values[key] = max;
      });
    });
  }

  function emit() {
    sources.forEach((source) => {
      tickHandler(buildPayload(source), source.topic);
    });
  }

  function start(onTick) {
    if (typeof onTick === "function") tickHandler = onTick;
    if (running) return;
    if (!sources.length) setSources(null);
    running = true;
    emit();
    timer = setInterval(function () {
      walk();
      emit();
    }, 2000);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    running = false;
  }

  /* Perintah dari tombol/switch kontrol: toggle field sesuai JSON path widget
     pada topic widget itu (per grup terpisah).
     Kalau `desired` diberikan (0/1), field dipaksa ke nilai itu — dipakai
     switch yang harus menyalakan/mematikan sesuai state yang ditampilkan. */
  function command(widget, desired) {
    const source = sourceFor(widget.topic);
    if (!source) return 0;
    const values = state[source.topic];
    const key = widget.path && SIM_FIELDS[widget.path] ? widget.path : "pump";
    if (desired === 0 || desired === 1) {
      values[key] = desired;
    } else {
      values[key] = values[key] ? 0 : 1;
    }
    tickHandler(buildPayload(source), source.topic);
    return values[key];
  }

  function isRunning() {
    return running;
  }

  function topic() {
    return sources.length ? sources[0].topic : DEFAULT_TOPIC;
  }

  function topics() {
    return sources.map((s) => s.topic);
  }

  resetState();

  return {
    start: start,
    stop: stop,
    command: command,
    isRunning: isRunning,
    buildPayload: buildPayload,
    setSources: setSources,
    topic: topic,
    topics: topics,
  };
})();
