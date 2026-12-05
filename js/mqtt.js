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

    client = window.mqtt.connect(url, {
      clientId: sanitizeClientId(cfg.clientId),
      username: cfg.username || undefined,
      password: cfg.password || undefined,
      reconnectPeriod: 5000,
      connectTimeout: 10000,
      clean: true,
    });

    client.on("connect", () => {
      setStatus("connected", "Terhubung ke " + url);
      // Subscribe ulang seluruh topic yang tercatat (mis. setelah reconnect).
      const topics = Array.from(subscriptions);
      if (topics.length) client.subscribe(topics, { qos: 0 });
    });

    client.on("reconnect", () => setStatus("reconnecting", "Menghubungkan ulang…"));
    client.on("offline", () => setStatus("offline", "Broker tidak terjangkau"));
    client.on("close", () => {
      if (client) setStatus("offline", "Koneksi ditutup");
    });
    client.on("error", (err) => {
      setStatus("error", err && err.message ? err.message : "Kesalahan MQTT");
    });
    client.on("message", (topic, payload) => {
      messageHandler(topic, payload.toString());
    });

    return client;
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
