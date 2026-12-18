import type {
  LiveSnapshot,
  LiveStatus,
  LiveScope,
  LiveRouteStyle,
} from "../utils/types/live";
import { liveScopeQuery } from "../utils/live-scope";
import { LiveVehicleStore } from "../utils/transjakarta-live";

/** MQTT adapter boundary permits lifecycle tests with no external broker. */
export interface LiveTransport {
  stop(): void;
}
export interface TransportEvents {
  ready(): void;
  message(payload: unknown, retained: boolean): void;
  /** Optional short failure reason (error code or message, no payload). */
  failed(reason?: string): void;
}
export interface LiveFailure {
  reason: string;
  at: number;
}
export interface LiveHealth {
  status: LiveStatus;
  lastMessageAt: number | null;
  lastMessageAgeMs: number | null;
  lastFailure: LiveFailure | null;
}
export type ConnectLive = (events: TransportEvents) => LiveTransport;

/** Exactly one upstream connection per sidecar, started on demand, no history. */
export class LiveHub {
  private viewers = 0;
  private transport: LiveTransport | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private attempt = 0;
  private state: LiveStatus = "disconnected";
  private lastMessage: number | null = null;
  private lastFailureInfo: LiveFailure | null = null;
  private store: LiveVehicleStore;
  constructor(
    readonly routes: ReadonlyMap<string, string>,
    private connect: ConnectLive,
    private options: {
      now?: () => number;
      idleMs?: number;
      retryMs?: number;
      random?: () => number;
      styles?: ReadonlyMap<string, LiveRouteStyle>;
      /** Receives structured sidecar events; tests leave it unset. */
      log?: (entry: Record<string, unknown>) => void;
    } = {},
  ) {
    this.store = new LiveVehicleStore(routes, undefined, options.styles);
  }
  get clientCount() {
    return this.viewers;
  }
  get status(): LiveStatus {
    return this.state;
  }
  get lastMessageAt() {
    return this.lastMessage;
  }
  get lastFailure() {
    return this.lastFailureInfo;
  }
  /** Delivery evidence, so a dead upstream cannot look healthy. */
  health(): LiveHealth {
    const last = this.lastMessage;
    return {
      status: this.state,
      lastMessageAt: last,
      lastMessageAgeMs: last === null ? null : Math.max(0, this.now() - last),
      lastFailure: this.lastFailureInfo,
    };
  }
  private now() {
    return (this.options.now ?? Date.now)();
  }
  acquire(): () => void {
    this.viewers++;
    if (this.idle) {
      clearTimeout(this.idle);
      this.idle = null;
    }
    if (!this.transport && !this.retry) this.start();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.viewers--;
      if (!this.viewers)
        this.idle = setTimeout(
          () => this.stop(),
          this.options.idleMs ?? 10_000,
        );
    };
  }
  snapshot(scope: string | LiveScope): LiveSnapshot {
    const filter =
      typeof scope === "string" ? { routeId: scope, bounds: null } : scope;
    const now = this.now();
    return {
      routeId: filter.routeId,
      scopeKey: liveScopeQuery(filter),
      serverTime: now,
      status: this.state,
      vehicles: this.store.snapshot(filter, now),
    };
  }
  private start() {
    const gen = ++this.generation;
    this.state = this.attempt ? "reconnecting" : "connecting";
    // Connectors must report asynchronously, as MQTT.js does.
    try {
      this.transport = this.connect({
        ready: () => {
          if (gen !== this.generation) return;
          this.state = "live";
          this.attempt = 0;
          this.options.log?.({ event: "live_upstream_ready" });
        },
        message: (p, retained) => {
          if (gen !== this.generation || this.state !== "live") return;
          const now = this.now();
          this.lastMessage = now;
          this.store.ingest(p, now, retained);
        },
        failed: (reason) => this.failed(gen, reason),
      });
    } catch (error) {
      this.failed(
        gen,
        error instanceof Error
          ? error.message.slice(0, 200)
          : "connector-threw",
      );
    }
  }
  private failed(gen: number, reason = "upstream-failed") {
    if (gen !== this.generation) return;
    ++this.generation;
    this.transport?.stop();
    this.transport = null;
    this.state = "reconnecting";
    this.lastFailureInfo = { reason, at: this.now() };
    if (!this.viewers) {
      this.stop();
      return;
    }
    const base = this.options.retryMs ?? 1000;
    const delay = Math.min(30_000, base * 2 ** Math.min(this.attempt++, 5));
    const jitter = 0.8 + (this.options.random ?? Math.random)() * 0.4;
    const wait = Math.min(30_000, delay * jitter);
    this.options.log?.({
      event: "live_upstream_failure",
      reason,
      attempt: this.attempt,
      retryMs: Math.round(wait),
    });
    this.retry = setTimeout(() => {
      this.retry = null;
      if (this.viewers) this.start();
    }, wait);
  }
  stop() {
    ++this.generation;
    if (this.idle) clearTimeout(this.idle);
    if (this.retry) clearTimeout(this.retry);
    this.idle = this.retry = null;
    this.transport?.stop();
    this.transport = null;
    this.state = "disconnected";
    this.lastMessage = null;
    this.store.clear();
  }
}
