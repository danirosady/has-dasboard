/* Wrapper MQTT.js: connect / subscribe / publish, pencocokan wildcard topic,
   dan laporan status koneksi. Di-port dari iotmobile/src/lib/mqttClient.js. */
window.MqttClient = (function () {
  let client = null;
  let currentCfg = null;
  let statusHandler = function () {};
  let messageHandler = function () {};
  const subscriptions = new Set();

  function setMessageHandler(fn) {
    messageHandler = typeof fn === "function" ? fn : function () {};
  }

  function sanitizeClientId(id) {
    const cleaned = String(id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 23);
    return cleaned || "faperta-" + Math.random().toString(36).slice(2, 9);
  }

  function buildUrl(cfg) {
    const scheme = cfg.secure ? "wss" : "ws";
    const path = String(cfg.path || "/mqtt");
    const normalized = path.startsWith("/") ? path : "/" + path;
    return `${scheme}://${cfg.host}:${cfg.port}${normalized}`;
  }

  /* Topic MQTT dengan wildcard # dan + */
  function matchTopic(pattern, topic) {
    if (!pattern || !topic) return false;
    if (pattern === topic) return true;
    const expression = new RegExp(
      "^" +
        pattern
          .split("/")
          .map((segment) =>
            segment === "#" ? ".*" : segment === "+" ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          )
          .join("\\/") +
        "$"
    );
    return expression.test(topic);
  }

  function setStatus(state, detail) {
    statusHandler(state, detail);
  }

  /* MQTT.js hanya menampilkan "Connection refused: Unacceptable protocol
     version" untuk CONNACK dengan reason code 4/5. Terjemahkan ke
     bahasa yang bisa ditindaklanjuti operator. */
  function translateError(message) {
    const text = String(message || "");
    if (/Connection refused/i.test(text)) {
      if (/Unacceptable protocol version/i.test(text)) {
        return "Broker menolak koneksi (username/password salah atau tidak diisi). " +
          "Isi kredensial pada pengaturan Broker.";
      }
      if (/Not authorized/i.test(text)) {
        return "Broker menolak sesi ini (username tidak punya izin). " +
          "Periksa kredensial pada pengaturan Broker.";
      }
      if (/Bad username or password/i.test(text)) {
        return "Broker menolak kredensial (username/password salah). " +
          "Periksa pengaturan Broker.";
      }
      return "Broker menolak koneksi (" + text + "). " +
        "Periksa host/port dan kredensial pada pengaturan Broker.";
    }
    return text;
  }

  function connect(cfg, onStatus) {
    if (typeof onStatus === "function") statusHandler = onStatus;
    currentCfg = cfg;

    if (typeof window.mqtt === "undefined" || !window.mqtt.connect) {
      setStatus("error", "MQTT.js gagal dimuat (vendor/mqtt.min.js)");
      return null;
    }

    disconnect();

    const url = buildUrl(cfg);
    setStatus("connecting", "Menghubungkan ke " + url);

    const conn = window.mqtt.connect(url, {
      clientId: sanitizeClientId(cfg.clientId),
      username: cfg.username || undefined,
      password: cfg.password || undefined,
      reconnectPeriod: 5000,
      connectTimeout: 10000,
      clean: true,
    });
    client = conn;

    /* Semua handler memakai "conn" (instance milik koneksi ini), bukan
       variabel "client" yang bisa sudah menunjuk ke koneksi berikutnya.
       tanpa ini, event "close"/"connect" dari koneksi lama menimpa status
       koneksi yang baru — dashboard ikut tampil "Terputus" padahal
       sudah tersambung. */
    conn.on("connect", () => {
      if (conn !== client) return;
      setStatus("connected", "Terhubung ke " + url);
      // Subscribe ulang seluruh topic yang tercatat (mis. setelah reconnect).
      const topics = Array.from(subscriptions);
      if (topics.length) conn.subscribe(topics, { qos: 0 });
    });

    conn.on("reconnect", () => {
      if (conn !== client) return;
      setStatus("reconnecting", "Menghubungkan ulang…");
    });
    conn.on("offline", () => {
      if (conn !== client) return;
      setStatus("offline", "Broker tidak terjangkau");
    });
    conn.on("close", () => {
      if (conn !== client) return;
      setStatus("offline", "Koneksi ditutup");
    });
    conn.on("error", (err) => {
      if (conn !== client) return;
      const msg = err && err.message ? err.message : "Kesalahan MQTT";
      setStatus("error", translateError(msg));
    });
    conn.on("message", (topic, payload) => {
      if (conn !== client) return;
      messageHandler(topic, payload.toString());
    });

    return conn;
  }

  function subscribe(topic) {
    if (!topic) return;
    if (!subscriptions.has(topic)) {
      subscriptions.add(topic);
      if (client && client.connected) client.subscribe(topic, { qos: 0 });
    }
  }

  function unsubscribe(topic) {
    if (!subscriptions.has(topic)) return;
    subscriptions.delete(topic);
    if (client && client.connected) client.unsubscribe(topic);
  }

  function publish(topic, payload) {
    if (!client || !client.connected) return false;
    const message = typeof payload === "string" ? payload : JSON.stringify(payload);
    client.publish(topic, message, { qos: 0 });
    return true;
  }

  function disconnect() {
    if (client) {
      client.end(true);
      client = null;
    }
    setStatus("offline", "Terputus");
  }

  function isConnected() {
    return Boolean(client && client.connected);
  }

  function currentTopics() {
    return Array.from(subscriptions);
  }

  function resetSubscriptions() {
    subscriptions.clear();
  }

  return {
    connect: connect,
    disconnect: disconnect,
    setMessageHandler: setMessageHandler,
    subscribe: subscribe,
    unsubscribe: unsubscribe,
    publish: publish,
    isConnected: isConnected,
    matchTopic: matchTopic,
    buildUrl: buildUrl,
    sanitizeClientId: sanitizeClientId,
    currentTopics: currentTopics,
    resetSubscriptions: resetSubscriptions,
    getClient: function () { return client; },
  };
})();
