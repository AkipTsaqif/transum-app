import { randomBytes } from "node:crypto";
import mqtt from "mqtt";
import type { ConnectLive } from "./hub";

/**
 * Verified 2026-12-18: the old host `mqtt.tj.co.id` no longer exists in DNS
 * (NXDOMAIN), and the broker moved to native MQTT over TLS on port 8883
 * under `transjakarta.co.id`. The anonymous contract is unchanged: a
 * credential-free client whose ID starts with `mqttjs_`.
 */
export const TRANSJAKARTA_MQTT_URL = "mqtts://mqtt.transjakarta.co.id:8883";

/** Safe failure text: error code and message only, never a payload or socket. */
const describe = (error: unknown) => {
  if (error && typeof error === "object") {
    const { code, message } = error as { code?: unknown; message?: unknown };
    const parts = [code, message].filter(
      (part): part is string => typeof part === "string" && part.length > 0,
    );
    if (parts.length) return parts.join(": ").slice(0, 200);
  }
  return "upstream-error";
};

export const connectTransjakarta: ConnectLive = (events) => {
  const client = mqtt.connect(TRANSJAKARTA_MQTT_URL, {
    clientId: `mqttjs_${randomBytes(12).toString("hex")}`,
    protocolVersion: 4,
    clean: true,
    keepalive: 30,
    connectTimeout: 15_000,
    reconnectPeriod: 0,
    queueQoSZero: false,
    resubscribe: false,
  });
  let stopped = false;
  let reported = false;
  let subscriptionTimer: ReturnType<typeof setTimeout> | null = null;
  const fail = (reason: string) => {
    if (stopped || reported) return;
    reported = true;
    events.failed(reason);
  };
  client.on("connect", () => {
    subscriptionTimer = setTimeout(() => fail("suback-timeout"), 10_000);
    client.subscribe("/mobile_armada/#", { qos: 0 }, (err, grants) => {
      if (subscriptionTimer) clearTimeout(subscriptionTimer);
      subscriptionTimer = null;
      if (stopped) return;
      if (err) fail(`subscribe: ${describe(err)}`);
      else if (!grants?.length || grants.some((g) => Number(g.qos) >= 128))
        fail("suback-refused");
      else events.ready();
    });
  });
  client.on("message", (topic, bytes, packet) => {
    if (
      stopped ||
      !topic.startsWith("/mobile_armada/") ||
      bytes.length > 128 * 1024
    )
      return;
    try {
      events.message(JSON.parse(bytes.toString("utf8")), packet.retain);
    } catch {
      /* bad upstream packet, no log of fleet payload */
    }
  });
  client.on("error", (error) => fail(describe(error)));
  client.on("close", () => fail("connection-closed"));
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (subscriptionTimer) clearTimeout(subscriptionTimer);
      client.end(true);
    },
  };
};
