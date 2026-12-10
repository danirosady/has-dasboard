/* Render widget: geometri SVG gauge, ekstraksi nilai JSON, dan pembaruan kartu.
   Matematika busur mengikuti GaugeWidget.jsx (iotmobile): busur 270°,
   0° = atas, searah jam. */
window.Widgets = (function () {
  /* ── Geometri gauge ───────────────────────────────────────── */

  const START = 225;
  const TOTAL_SWEEP = 270;
  const CX = 80;
  const CY = 90;
  const R = 58;

  function getPoint(cx, cy, r, angleDeg) {
    const rad = (angleDeg - 90) * (Math.PI / 180);
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  function arcPath(cx, cy, r, startDeg, endDeg) {
    const s = getPoint(cx, cy, r, startDeg);
    const e = getPoint(cx, cy, r, endDeg);
    const sweep = ((endDeg - startDeg) % 360 + 360) % 360;
    const large = sweep > 180 ? 1 : 0;
    return (
      `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} ` +
      `A ${r} ${r} 0 ${large} 1 ${e.x.toFixed(2)} ${e.y.toFixed(2)}`
    );
  }

  function pctFor(value, min, max) {
    const span = max - min || 1;
    return Math.max(0, Math.min(1, (value - min) / span));
  }

  function zoneColor(widget, value) {
    if (value === null || value === undefined || Number.isNaN(value)) return widget.color;
    const z = widget.zones;
    if (z) {
      // Batas bawah didahulukan: nilai kecil sama-sama bisa alarm.
      if (Number.isFinite(z.critLow) && value <= z.critLow) return "#F87171";
      if (Number.isFinite(z.warnLow) && value <= z.warnLow) return "#FBBF24";
      if (Number.isFinite(z.crit) && value >= z.crit) return "#F87171";
      if (Number.isFinite(z.warn) && value >= z.warn) return "#FBBF24";
    }
    return widget.color;
  }

  /* Tingkat keparahan satu widget untuk lampu status grup:
     "crit" (merah/alarm), "warn" (kuning/warning), "ok" (hijau/normal),
     atau "unknown" (belum ada data — tidak menyalakan lampu apa pun).
     Widget kontrol (button/switch) tidak punya zona alarm — warnanya
     hanya status data, bukan warna aksen.

     Widget "officialStatus" (field `status` dari payload firmware)
     mengikuti NORMAL / WARNING / ALARM apa adanya — zona numerik
     tidak boleh menimpa status resmi perangkat. */
  function severityFor(widget) {
    const state = widget.state || "no-data";
    if (state === "error") return "crit";
    if (state === "stale") return "warn";
    if (state !== "ok") return "unknown";
    if (widget.type === "button" || widget.type === "switch") return "ok";
    /* Widget system consolidated tidak punya zona numerik — severity-nya
       berasal dari status resmi firmware (diurus di app.js). */
    if (widget.type === "system") return "unknown";

    if (widget.officialStatus) {
      const map = window.AppConfig.FIRMWARE_STATUS_SEVERITY || {};
      const key = String(widget.lastValue || "").trim().toUpperCase();
      return map[key] || "unknown";
    }

    const numeric = isNumeric(widget.lastValue) ? Number(widget.lastValue) : null;
    if (numeric === null) return widget.zones ? "unknown" : "ok";
    const color = zoneColor(widget, numeric);
    return color === "#F87171" ? "crit" : color === "#FBBF24" ? "warn" : "ok";
  }

  /* ── Format & ekstraksi nilai ─────────────────────────────── */

  function formatValue(value, decimals) {
    if (value === null || value === undefined) return "--";
    if (typeof value === "boolean") return value ? "ON" : "OFF";
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return "--";
      return value.toFixed(decimals);
    }
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  }

  function isNumeric(value) {
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value === "string" && value.trim() !== "") {
      const n = Number(value);
      return Number.isFinite(n);
    }
    return false;
  }

  /* Ambil nilai dari payload pada dot-path.
     Returns { found:boolean, value:any, raw:boolean } */
  function extractValue(payload, path) {
    if (!path) {
      return { found: true, value: payload, raw: typeof payload !== "object" || payload === null };
    }
    let current = payload;
    const segments = String(path).split(".").filter((s) => s !== "");
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (current === null || current === undefined) return { found: false, value: undefined, raw: false };
      if (Array.isArray(current) && /^\d+$/.test(seg)) {
        current = current[Number(seg)];
        continue;
      }
      if (typeof current !== "object") return { found: false, value: undefined, raw: false };
      if (!Object.prototype.hasOwnProperty.call(current, seg)) {
        return { found: false, value: undefined, raw: false };
      }
      current = current[seg];
    }
    return { found: true, value: current, raw: typeof current !== "object" || current === null };
  }

  function parsePayload(payloadText) {
    try {
      return { ok: true, data: JSON.parse(payloadText) };
    } catch (err) {
      return { ok: false, data: payloadText };
    }
  }

  /* ── Gauge SVG ────────────────────────────────────────────── */

  function gaugeSVG(widget) {
    const track = arcPath(CX, CY, R, START, START + TOTAL_SWEEP);
    const ticks = [];
    for (let i = 0; i <= 4; i++) {
      const angle = START + (i / 4) * TOTAL_SWEEP;
      const outer = getPoint(CX, CY, R + 5, angle);
      const inner = getPoint(CX, CY, R + 1, angle);
      ticks.push(
        `<line class="gauge-tick" x1="${inner.x.toFixed(2)}" y1="${inner.y.toFixed(2)}" x2="${outer.x.toFixed(2)}" y2="${outer.y.toFixed(2)}" />`
      );
    }
    const minLabel = getPoint(CX, CY, R + 15, START);
    const maxLabel = getPoint(CX, CY, R + 15, START + TOTAL_SWEEP);

    return `
<svg class="gauge" viewBox="0 0 160 160" role="img">
  <path class="gauge-track" d="${track}" />
  <g class="gauge-zones"></g>
  <path class="gauge-value" d="" style="stroke:${widget.color}" />
  ${ticks.join("")}
  <line class="gauge-needle" x1="${CX}" y1="${CY}" x2="${CX}" y2="${CY - 30}" style="stroke:${widget.color}" />
  <circle class="gauge-hub" cx="${CX}" cy="${CY}" r="7" />
  <circle class="gauge-pin" cx="${CX}" cy="${CY}" r="3.5" style="fill:${widget.color}" />
  <text class="gauge-readout" x="${CX}" y="${CY + 30}" text-anchor="middle">--</text>
  <text class="gauge-unit" x="${CX}" y="${CY + 43}" text-anchor="middle"></text>
  <text class="gauge-tick-label" x="${minLabel.x.toFixed(2)}" y="${(minLabel.y + 3).toFixed(2)}" text-anchor="middle">${widget.min}</text>
  <text class="gauge-tick-label" x="${maxLabel.x.toFixed(2)}" y="${(maxLabel.y + 3).toFixed(2)}" text-anchor="middle">${widget.max}</text>
</svg>`;
  }

  function drawZones(svg, widget) {
    const layer = svg.querySelector(".gauge-zones");
    if (!layer) return;
    layer.innerHTML = "";
    if (!widget.zones) return;

    const z = widget.zones;
    const bands = [];
    if (Number.isFinite(z.critLow)) {
      bands.push({ from: widget.min, to: z.critLow, color: "#F87171" });
      bands.push({ from: z.critLow, to: Number.isFinite(z.warnLow) ? z.warnLow : z.critLow, color: "#FBBF24" });
    } else if (Number.isFinite(z.warnLow)) {
      bands.push({ from: widget.min, to: z.warnLow, color: "#FBBF24" });
    }
    if (Number.isFinite(z.warn)) {
      bands.push({ from: z.warn, to: Number.isFinite(z.crit) ? z.crit : z.warn, color: "#FBBF24" });
      if (Number.isFinite(z.crit)) bands.push({ from: z.crit, to: widget.max, color: "#F87171" });
    }
    bands.forEach((band) => {
      const from = Math.max(widget.min, band.from);
      const to = Math.min(widget.max, band.to);
      if (!(to > from)) return;
      const a0 = START + pctFor(from, widget.min, widget.max) * TOTAL_SWEEP;
      const a1 = START + pctFor(to, widget.min, widget.max) * TOTAL_SWEEP;
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", arcPath(CX, CY, R, a0, a1));
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", band.color);
      path.setAttribute("stroke-width", "9");
      path.setAttribute("stroke-linecap", "butt");
      path.setAttribute("opacity", "0.22");
      layer.appendChild(path);
    });
  }

  /* ── Tangki air (level + animasi gelombang) ───────────────── */

  /* Geometri tangki dalam viewBox 0 0 160 170. */
  const TANK = {
    top: 18,
    bottom: 142,
    height: 124,
    width: 96,
    left: 32,
  };

  /* Satu gelombang sinusoidal. Setiap guncungan (hump) lebarnya 30 unit
     dan bergantian naik/turun, jadi periodenya 60 unit — animasi harus
     menggeser tepat 60 unit agar sambungan loop tidak terlihat.
     Jalur membentang dari -70 sampai 230 (5 periode) supaya tetap menutup
     tangki setelah digeser. */
  const WAVE_PERIOD = 60;
  const WAVE_PATH =
    "M -70 0 Q -55 -7 -40 0 T -10 0 T 20 0 T 50 0 T 80 0 T 110 0 " +
    "T 140 0 T 170 0 T 200 0 T 230 0 L 230 200 L -70 200 Z";

  function tankSVG(widget) {
    const clipId = "tank-clip-" + widget.id;
    return `
<svg class="tank" viewBox="0 0 160 170" role="img" style="--water:${widget.color}">
  <defs>
    <clipPath id="${clipId}">
      <rect x="${TANK.left}" y="${TANK.top}" width="${TANK.width}" height="${TANK.height}" rx="8" />
    </clipPath>
  </defs>
  <rect class="tank-glass" x="28" y="14" width="104" height="132" rx="10" />
  <g clip-path="url(#${clipId})">
    <g class="tank-water" style="transform: translate(0px, ${TANK.bottom}px)">
      <g class="tank-wave tank-wave-back"><path d="${WAVE_PATH}" /></g>
      <g class="tank-wave tank-wave-front"><path d="${WAVE_PATH}" /></g>
    </g>
  </g>
  <rect class="tank-outline" x="28" y="14" width="104" height="132" rx="10" />
  <line class="tank-mark" x1="${TANK.left}" y1="${TANK.top}" x2="${TANK.left + TANK.width}" y2="${TANK.top}" />
  <line class="tank-mark" x1="${TANK.left}" y1="${TANK.bottom}" x2="${TANK.left + TANK.width}" y2="${TANK.bottom}" />
  <text class="tank-scale" x="134" y="${TANK.top + 3}">${widget.max}</text>
  <text class="tank-scale" x="134" y="${TANK.bottom + 3}">${widget.min}</text>
  <text class="tank-readout" x="80" y="80" text-anchor="middle">--</text>
  <text class="tank-unit" x="80" y="96" text-anchor="middle"></text>
</svg>`;
  }

  function updateWater(el, widget) {
    const svg = el.querySelector(".tank");
    if (!svg) return;
    const water = svg.querySelector(".tank-water");
    const readout = svg.querySelector(".tank-readout");
    const unitEl = svg.querySelector(".tank-unit");
    if (unitEl) unitEl.textContent = widget.unit || "";
    if (!water) return;

    const numeric = isNumeric(widget.lastValue) ? Number(widget.lastValue) : null;
    const color = zoneColor(widget, numeric);
    svg.style.setProperty("--water", color);

    if (numeric === null) {
      water.style.transform = "translate(0px, " + TANK.bottom + "px)";
      if (readout) readout.textContent = "--";
    } else {
      const pct = pctFor(numeric, widget.min, widget.max);
      const y = TANK.bottom - pct * TANK.height;
      water.style.transform = "translate(0px, " + y.toFixed(2) + "px)";
      if (readout) readout.textContent = formatValue(numeric, widget.decimals);
    }
    if (readout) readout.style.fill = color !== widget.color ? color : "";
  }

  /* ── Pembuatan kartu ─────────────────────────────────────── */

  function bodyHTML(widget) {
    switch (widget.type) {
      case "gauge":
        return `<div class="widget-body">${gaugeSVG(widget)}</div>`;
      case "number":
        return `<div class="widget-body"><div class="w-number">
            <span class="num-value">--</span><span class="num-unit"></span>
          </div></div>`;
      case "text":
        return `<div class="widget-body"><div class="w-text is-plain">--</div></div>`;
      case "water":
        return `<div class="widget-body">${tankSVG(widget)}</div>`;
      case "button":
        return `<div class="widget-body"><div class="w-button-wrap">
            <button class="w-button" type="button" data-act="press"></button>
            <div class="w-button-state off">—</div>
          </div></div>`;
      case "switch":
        return `<div class="widget-body"><div class="w-switch-wrap">
            <button class="w-switch" type="button" data-act="toggle" role="switch" aria-checked="false">
              <span class="w-switch-track"><span class="w-switch-thumb"></span></span>
              <span class="w-switch-text">OFF</span>
            </button>
            <div class="w-switch-caption"></div>
            <div class="w-switch-state off">—</div>
            <div class="w-switch-reason"></div>
          </div></div>`;
      case "system":
        return `<div class="widget-body"><div class="system-info">
            <div class="system-row" data-row="uptime"><span>Uptime</span><strong>--</strong></div>
            <div class="system-row" data-row="rssi"><span>Sinyal WiFi</span><strong>--</strong></div>
            <div class="system-row" data-row="conn"><span>Koneksi</span><strong>--</strong></div>
            <div class="system-row" data-row="ssid"><span>SSID</span><strong>--</strong></div>
          </div></div>`;
      default:
        return `<div class="widget-body"></div>`;
    }
  }

  function buildCard(widget) {
    const el = document.createElement("article");
    el.className = "widget-card";
    el.dataset.widgetId = widget.id;
    el.dataset.type = widget.type;
    el.dataset.state = widget.state || "no-data";

    el.innerHTML = `
      <header class="widget-head">
        <h3 class="widget-title" title="${escapeHTML(widget.title)}">${escapeHTML(widget.title)}</h3>
        <div class="widget-tools">
          <span class="state-dot" title="Belum ada data"></span>
          <button class="btn-icon" type="button" data-act="edit" title="Edit">&#9998;</button>
          <button class="btn-icon" type="button" data-act="up" title="Naik">&#9650;</button>
          <button class="btn-icon" type="button" data-act="down" title="Turun">&#9660;</button>
          <button class="btn-icon danger" type="button" data-act="remove" title="Hapus">&#10005;</button>
        </div>
      </header>
      ${bodyHTML(widget)}
      <footer class="widget-meta">
        <span class="m-path" title="JSON path">${escapeHTML(widget.path || "payload")}</span>
        <span class="m-seen">—</span>
      </footer>
      <span class="sim-tag" hidden>SIM</span>`;

    if (widget.type === "button") {
      el.querySelector(".w-button").textContent = widget.label || widget.title;
    }
    if (widget.type === "switch") {
      const caption = el.querySelector(".w-switch-caption");
      if (caption) caption.textContent = widget.label || widget.title;
    }
    if (widget.type === "number") {
      el.querySelector(".num-unit").textContent = widget.unit || "";
    }
    if (widget.type === "gauge") {
      const unit = el.querySelector(".gauge-unit");
      if (unit) unit.textContent = widget.unit || "";
      drawZones(el.querySelector(".gauge"), widget);
    }
    if (widget.type === "water") {
      const unit = el.querySelector(".tank-unit");
      if (unit) unit.textContent = widget.unit || "";
    }
    return el;
  }

  function escapeHTML(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* ── Pembaruan tampilan ──────────────────────────────────── */

  function updateWidget(el, widget) {
    const state = widget.state || "no-data";
    el.dataset.state = state;

    const title = el.querySelector(".widget-title");
    if (title) {
      title.textContent = widget.title;
      title.setAttribute("title", widget.title);
    }

    const seen = el.querySelector(".m-seen");
    if (seen) {
      seen.textContent = widget.lastSeen
        ? new Date(widget.lastSeen).toLocaleTimeString("id-ID", { hour12: false })
        : "—";
    }
    const dot = el.querySelector(".state-dot");
    if (dot) {
      dot.title =
        state === "ok" ? "Data diterima" :
        state === "stale" ? "Data tidak diperbarui (stale)" :
        state === "error" ? "Format payload tidak valid" :
        "Belum ada data";
    }

    if (widget.type === "gauge") updateGauge(el, widget);
    if (widget.type === "number") updateNumber(el, widget);
    if (widget.type === "text") updateText(el, widget);
    if (widget.type === "button") updateButton(el, widget);
    if (widget.type === "switch") updateSwitch(el, widget);
    if (widget.type === "water") updateWater(el, widget);
    if (widget.type === "system") updateSystem(el, widget);
  }

  /* ── Widget system (multi-baris) ──────────────────────────── */

  /* Data consolidated diambil dari dua topik: payload `status`
     (uptime, rssi, ssid) dan topik `availability` (koneksi perangkat).
     Nilai disimpan di widget.systemData oleh app.js. */
  function formatUptime(seconds) {
    const s = Number(seconds);
    if (!Number.isFinite(s) || s < 0) return "--";
    const total = Math.floor(s);
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    const hms = pad(hours) + ":" + pad(minutes) + ":" + pad(secs);
    return days > 0 ? days + "h " + hms : hms;
  }

  function formatRssi(rssi) {
    const n = Number(rssi);
    if (!Number.isFinite(n)) return "--";
    return n + " dBm";
  }

  function rssiQuality(rssi) {
    const n = Number(rssi);
    if (!Number.isFinite(n)) return "--";
    if (n >= -55) return "Sangat baik";
    if (n >= -67) return "Baik";
    if (n >= -75) return "Sedang";
    if (n >= -85) return "Lemah";
    return "Sangat lemah";
  }

  function updateSystem(el, widget) {
    const data = widget.systemData || {};
    const set = (row, text, cls) => {
      const line = el.querySelector('.system-row[data-row="' + row + '"]');
      if (!line) return;
      const value = line.querySelector("strong");
      if (value) value.textContent = text;
      line.classList.remove("is-online", "is-offline");
      if (cls) line.classList.add(cls);
    };

    set("uptime", formatUptime(data.uptime));
    set("rssi", data.rssi === undefined || data.rssi === null ? "--" : formatRssi(data.rssi) + " · " + rssiQuality(data.rssi));

    const availability = String(data.availability || "").toLowerCase();
    if (availability === "online") set("conn", "ONLINE", "is-online");
    else if (availability === "offline") set("conn", "OFFLINE", "is-offline");
    else set("conn", "--");

    const ssid = data.ssid === undefined || data.ssid === null ? "" : String(data.ssid).trim();
    set("ssid", ssid || "--");
  }

  function updateGauge(el, widget) {
    const svg = el.querySelector(".gauge");
    if (!svg) return;
    const valuePath = svg.querySelector(".gauge-value");
    const needle = svg.querySelector(".gauge-needle");
    const readout = svg.querySelector(".gauge-readout");
    const pin = svg.querySelector(".gauge-pin");

    const numeric = isNumeric(widget.lastValue) ? Number(widget.lastValue) : null;
    const color = zoneColor(widget, numeric);

    if (numeric === null) {
      valuePath.setAttribute("d", "");
      needle.setAttribute("x2", CX);
      needle.setAttribute("y2", CY - 30);
      readout.textContent = "--";
    } else {
      const pct = pctFor(numeric, widget.min, widget.max);
      const angle = START + pct * TOTAL_SWEEP;
      valuePath.setAttribute(
        "d",
        pct > 0.005 ? arcPath(CX, CY, R, START, angle) : ""
      );
      const tip = getPoint(CX, CY, R * 0.75, angle);
      needle.setAttribute("x2", tip.x.toFixed(2));
      needle.setAttribute("y2", tip.y.toFixed(2));
      readout.textContent = formatValue(numeric, widget.decimals);
    }
    valuePath.style.stroke = color;
    needle.style.stroke = color;
    if (pin) pin.style.fill = color;
  }

  function updateNumber(el, widget) {
    const valueEl = el.querySelector(".num-value");
    const unitEl = el.querySelector(".num-unit");
    if (unitEl) unitEl.textContent = widget.unit || "";
    if (!valueEl) return;

    if (widget.lastValue === undefined || widget.lastValue === null) {
      valueEl.textContent = "--";
      el.querySelector(".w-number").classList.remove("is-alarm");
      valueEl.style.color = "";
      return;
    }
    const numeric = isNumeric(widget.lastValue) ? Number(widget.lastValue) : null;
    valueEl.textContent = formatValue(widget.lastValue, widget.decimals);
    const color = zoneColor(widget, numeric);
    const alarm = numeric !== null && color === "#F87171";
    el.querySelector(".w-number").classList.toggle("is-alarm", alarm);
    valueEl.style.color = color !== widget.color ? color : "";
  }

  function updateText(el, widget) {
    const textEl = el.querySelector(".w-text");
    if (!textEl) return;
    if (widget.lastValue === undefined || widget.lastValue === null) {
      textEl.textContent = "--";
      textEl.classList.add("is-plain");
      return;
    }
    const value = widget.lastValue;
    if (typeof value === "string" && value.length > 120) {
      textEl.textContent = value.slice(0, 120) + "…";
    } else {
      textEl.textContent = formatValue(value, widget.decimals);
    }
    textEl.classList.toggle("is-plain", typeof value !== "string");
  }

  function updateButton(el, widget) {
    const stateEl = el.querySelector(".w-button-state");
    if (!stateEl) return;
    const value = widget.lastValue;
    if (value === undefined || value === null) {
      stateEl.textContent = "—";
      stateEl.className = "w-button-state off";
      return;
    }
    const label = formatValue(value, widget.decimals);
    stateEl.textContent = "State: " + label;
    const isOn = value === true || value === 1 || String(value).toUpperCase() === "ON";
    stateEl.className = "w-button-state " + (isOn ? "on" : "off");
  }

  /* ── Switch ──────────────────────────────────────────────── */

  /* Nilai dianggap ON bila true, 1, "1", "ON", atau "TRUE". */
  function isTruthyState(value) {
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value === "string") {
      const v = value.trim().toUpperCase();
      return v === "1" || v === "ON" || v === "TRUE" || v === "YES";
    }
    return false;
  }

  /* Switch mode operasi: nilainya bukan boolean, tapi string mode dari
     payload status firmware ("MANUAL" / "AUTO"). ON berarti MANUAL,
     OFF berarti AUTO. */
  function modeValueOf(widget, value) {
    const onValue = String(widget.switchOnValue || "MANUAL").toUpperCase();
    const offValue = String(widget.switchOffValue || "AUTO").toUpperCase();
    if (value === undefined || value === null) return "";
    const v = String(value).trim().toUpperCase();
    if (v === onValue) return onValue;
    if (v === offValue) return offValue;
    return v;
  }

  function updateSwitch(el, widget) {
    const btn = el.querySelector(".w-switch");
    const stateEl = el.querySelector(".w-switch-state");
    const reasonEl = el.querySelector(".w-switch-reason");
    if (!btn) return;

    const isMode = widget.modeSwitch === true;
    const on = widget.switchOn === true;
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-checked", on ? "true" : "false");
    const textEl = btn.querySelector(".w-switch-text");
    if (textEl) {
      if (isMode) {
        textEl.textContent = on
          ? String(widget.switchOnValue || "MANUAL")
          : String(widget.switchOffValue || "AUTO");
      } else {
        textEl.textContent = on ? "ON" : "OFF";
      }
    }

    const caption = el.querySelector(".w-switch-caption");
    if (caption) caption.textContent = widget.label || "";

    if (stateEl) {
      const value = widget.lastValue;
      if (value === undefined || value === null) {
        stateEl.textContent = "—";
        stateEl.className = "w-switch-state off";
      } else {
        // Teks polos, tanpa badge berwarna — kontras tidak boleh turun.
        // Origin "NONE" (belum ada instruksi) tidak jadi suffix — baris
        // state tetap polos "State: OFF".
        const origin = widget.origin && widget.origin !== "NONE" ? widget.origin : "";
        let label;
        if (isMode) {
          const mode = modeValueOf(widget, value);
          label = "State: " + (mode || (on ? "MANUAL" : "AUTO"));
        } else {
          label = "State: " + (on ? "ON" : "OFF");
        }
        stateEl.textContent = label + (origin ? " · " + origin : "");
        stateEl.className = "w-switch-state " + (on ? "on" : "off");
      }
    }

    // Baris reason selalu ada (tidak pakai hidden) supaya layout tidak
    // bergeser. Alasan kosong ditulis "—"; widget tanpa data origin
    // sama sekali dibiarkan kosong.
    if (reasonEl) {
      reasonEl.textContent = widget.reason || (widget.origin ? "—" : "");
    }
  }

  /* Method ini dipanggil setelah gadget berhasil di-publish. */
  function flashButton(el) {
    const btn = el.querySelector(".w-button") || el.querySelector(".w-switch");
    if (!btn) return;
    btn.classList.add("is-fired");
    setTimeout(() => btn.classList.remove("is-fired"), window.AppConfig.BUTTON_LOCKOUT_MS);
  }

  function setSimBadge(el, visible) {
    const tag = el.querySelector(".sim-tag");
    if (tag) tag.hidden = !visible;
  }

  return {
    buildCard: buildCard,
    updateWidget: updateWidget,
    flashButton: flashButton,
    setSimBadge: setSimBadge,
    extractValue: extractValue,
    parsePayload: parsePayload,
    formatValue: formatValue,
    isNumeric: isNumeric,
    isTruthyState: isTruthyState,
    modeValueOf: modeValueOf,
    zoneColor: zoneColor,
    severityFor: severityFor,
    updateWater: updateWater,
    getPoint: getPoint,
    arcPath: arcPath,
  };
})();
