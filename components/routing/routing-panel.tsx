"use client";

import { Button } from "@/components/ui/button";
import type { TransitMode } from "@/lib/gtfs";
import type { Journey, JourneyLeg } from "@/utils/routing";
import type { StationSearchHit } from "@/utils/types/gtfs";
import { ArrowLeft, ArrowRight, ArrowUpDown, Footprints, LoaderCircle, TrainFront, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface PickedStation extends StationSearchHit {
  mode: TransitMode;
  id: string;
}

const modeNames: Record<TransitMode, string> = {
  gtfs: "TransJakarta",
  krl: "KRL",
  mrt: "MRT Jakarta",
  lrt: "LRT Jakarta",
  lrtj: "LRT Jabodebek",
  "bdg-kci": "KAI Commuter",
  "bdg-kai": "KA Feeder",
  "bdg-mjt": "Metro Jabar Trans",
  "bdg-tmb": "Trans Metro Bandung",
  "bdg-damri": "DAMRI",
  "bdg-angkot": "Angkot",
};

function stopLabel(stop: PickedStation | null) {
  return stop ? `${stop.name} · ${modeNames[stop.mode]}` : "Pilih halte atau stasiun";
}

export function RoutingPanel({
  modes,
  onJourney,
  floating = false,
  onClose,
  onOpen,

}: {
  modes: readonly TransitMode[];
  onJourney?: (journey: Journey | null) => void;
  floating?: boolean;
  onClose?: () => void;
  onOpen?: () => void;
}) {
  if (!floating && onOpen) {
    return (
      <div className="border-b border-white/10 px-4 py-3">
        <button
          type="button"
          onClick={onOpen}
          className="flex w-full items-center justify-between text-left text-sm font-bold text-white hover:text-white/80"
        >
          <span>Cari perjalanan</span>
          <ArrowRight className="h-4 w-4 text-white/50" />
        </button>
      </div>
    );
  }
  const [from, setFrom] = useState<PickedStation | null>(null);
  const [to, setTo] = useState<PickedStation | null>(null);
  const [active, setActive] = useState<"from" | "to">("from");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<(StationSearchHit & { mode: TransitMode; id?: string })[]>([]);
  const [journeys, setJourneys] = useState<Journey[]>([]);
  const [activeJourney, setActiveJourney] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const routeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => routeRequest.current?.abort(), []);

  const close = () => {
    routeRequest.current?.abort();
    onClose?.();
  };

  useEffect(() => {
    if (query.trim().length < 2) {
      setHits([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void Promise.all(
        modes.map(async (mode) => {
          const response = await fetch(`/api/${mode}/search?q=${encodeURIComponent(query)}`, { signal: controller.signal });
          if (!response.ok) return [];
          const data = (await response.json()) as StationSearchHit[];
          return data.map((hit) => ({ ...hit, mode }));
        }),
      )
        .then((parts) => {
          if (!controller.signal.aborted) setHits(parts.flat().slice(0, 12));
        })
        .catch(() => {
          if (!controller.signal.aborted) setHits([]);
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [modes, query]);

  const choose = (hit: StationSearchHit & { mode: TransitMode }) => {
      const picked = { ...hit, id: hit.id };
    if (active === "from") setFrom(picked);
    else setTo(picked);
    setQuery("");
    setHits([]);
  };

  const resetResults = () => {
    routeRequest.current?.abort();
    setLoading(false);
    setJourneys([]);
    setActiveJourney(0);
    setError(null);
    onJourney?.(null);
  };

  const swap = () => {
    resetResults();
    setFrom(to);
    setTo(from);
  };

  const route = async () => {
    if (!from || !to) return;
    routeRequest.current?.abort();
    const controller = new AbortController();
    routeRequest.current = controller;
    setLoading(true);
    setError(null);
    setJourneys([]);
    setActiveJourney(0);
    onJourney?.(null);
    try {
      const params = new URLSearchParams({
        fromMode: from.mode,
        fromId: from.id,
        toMode: to.mode,
        toId: to.id,
      });
      const response = await fetch(`/api/routing?${params}`, { signal: controller.signal });
      const payload = (await response.json()) as { journey: Journey; journeys: Journey[]; error?: string };
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(payload.error ?? "Rute tidak ditemukan.");
      const results = payload.journeys?.length ? payload.journeys : [payload.journey];
      setJourneys(results);
      setActiveJourney(0);
      onJourney?.(results[0]);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "Gagal mencari rute.");
      }
    } finally {
      if (routeRequest.current === controller) {
        routeRequest.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  };

  return (
    <section className={`${floating ? "flex max-h-[calc(100vh-1.5rem)] min-h-0 w-full max-w-sm flex-col overflow-hidden rounded-lg bg-jakarta/95 text-white shadow-xl ring-1 ring-white/10 backdrop-blur-sm" : "border-b border-white/10 px-4 py-3"}`} aria-labelledby="routing-title">
      <div className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-2">
        {floating && onClose ? (
          <button type="button" onClick={close} className="mr-2 inline-flex items-center gap-1 text-xs text-white/60 hover:text-white">
            <ArrowLeft className="h-3.5 w-3.5" /> Kembali
          </button>
        ) : null}
        <h2 id="routing-title" className="font-pt-sans text-sm font-bold">Cari perjalanan</h2>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-[11px] text-white/45">berbasis rute Transum</span>
          {floating && onClose ? <button type="button" onClick={close} aria-label="Tutup pencarian perjalanan" className="text-white/50 hover:text-white"><X className="h-4 w-4" /></button> : null}
        </div>
      </div>
      <div className={`${floating ? "min-h-0 flex-1 overflow-y-auto px-3 pb-3" : ""} space-y-2`}>
        <div className="relative rounded-md border border-white/15 bg-white/5 p-1">
          {(["from", "to"] as const).map((side, index) => {
            const selected = side === "from" ? from : to;
            const isActive = active === side;
            const beginEdit = () => {
              setActive(side);
              setQuery("");
              setHits([]);
              if (selected) {
                resetResults();
                if (side === "from") setFrom(null);
                else setTo(null);
              }
            };
            return (
              <div key={side} className="relative flex items-center">
                <div
                  role="group"
                  aria-label={side === "from" ? "Pilih asal" : "Pilih tujuan"}
                  onClick={beginEdit}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-2 text-xs transition-colors ${isActive ? "bg-white/15" : "hover:bg-white/10"}`}
                >
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${side === "from" ? "bg-emerald-300" : "bg-rose-300"}`} />
                  {isActive && !selected ? (
                    <input
                      autoFocus
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder={side === "from" ? "Cari halte asal..." : "Cari halte tujuan..."}
                      aria-label={side === "from" ? "Cari halte asal" : "Cari halte tujuan"}
                      className="min-w-0 flex-1 bg-transparent text-white outline-none placeholder:text-white/50"
                    />
                  ) : (
                    <span className={`min-w-0 truncate ${selected ? "text-white" : "text-white/50"}`}>
                      {stopLabel(selected)}
                    </span>
                  )}
                </div>
                {index === 0 && <div className="absolute inset-x-2 bottom-0 border-b border-white/10" />}
              </div>
            );
          })}
          <button
            type="button"
            onClick={swap}
            disabled={!from && !to}
            className="absolute right-2 top-1/2 z-10 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-jakarta text-white/70 shadow-sm transition-colors hover:bg-white/15 hover:text-white disabled:opacity-40"
            aria-label="Tukar asal dan tujuan"
            title="Tukar asal dan tujuan"
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
          </button>
        </div>
        {hits.length > 0 && (
          <div className="max-h-48 overflow-y-auto border border-white/15 bg-white/10" role="listbox">
            {hits.map((hit) => (
              <button key={`${hit.mode}:${hit.name}:${hit.lat}:${hit.lon}`} type="button" onClick={() => choose(hit)} className="block w-full px-3 py-2 text-left text-xs text-white hover:bg-white/15">
                <span className="block">{hit.name}</span>
                <span className="text-white/45">{modeNames[hit.mode]} · {hit.routeCount} rute</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex gap-2">
          <Button type="button" onClick={() => void route()} disabled={!from || !to || loading} className="h-9 w-full bg-white text-jakarta hover:bg-white/90">
            {loading ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <ArrowRight className="mr-2 h-4 w-4" />}
            Cari rute
          </Button>
        </div>
      </div>
      {error && <p className={`${floating ? "px-3" : ""} mt-2 text-xs text-rose-200`} role="alert">{error}</p>}
      {journeys.length > 0 && (
        <div className={`${floating ? "px-3 pb-3" : ""} mt-3 space-y-2`}>
          {journeys.length > 1 && (
            <div className="grid grid-cols-3 gap-1" role="tablist" aria-label="Alternatif rute">
              {journeys.map((candidate, index) => (
                <button
                  key={candidate.routeKeys?.join("-") ?? index}
                  type="button"
                  role="tab"
                  aria-selected={activeJourney === index}
                  onClick={() => { setActiveJourney(index); onJourney?.(candidate); }}
                  className={`border px-1 py-1 text-[10px] ${activeJourney === index ? "border-white bg-white/20 text-white" : "border-white/15 text-white/55 hover:bg-white/10"}`}
                >
                  Opsi {index + 1}<br />±{candidate.durationMinutes} menit
                </button>
              ))}
            </div>
          )}
          <JourneyResult journey={journeys[activeJourney]} />
        </div>
      )}
    </section>
  );
}

function JourneyResult({ journey }: { journey: Journey }) {
  return (
    <div className="mt-3 border-t border-white/10 pt-3" aria-live="polite">
      <div className="mb-2 flex items-center justify-between text-[11px] text-white/55">
        <span>{journey.transfers} kali transit · ±{journey.durationMinutes} menit</span>
        <span>{journey.rideStops} halte · jalan {journey.walkingMeters} m</span>
      </div>
      <div className="space-y-2">
        {journey.legs.map((leg, index) => <JourneyLegView key={`${leg.kind}:${index}`} leg={leg} />)}
      </div>
    </div>
  );
}

function JourneyLegView({ leg }: { leg: JourneyLeg }) {
  if (leg.kind === "walk") {
    return <div className="flex items-center gap-2 text-xs text-white/65"><Footprints className="h-4 w-4" />Jalan kaki sekitar {Math.round(leg.distanceM)} m · {leg.durationMinutes ?? 1} menit</div>;
  }
  return (
    <div className="border-l-2 pl-3" style={{ borderColor: `#${leg.color}` }}>
      <div className="flex items-center gap-2 text-xs font-bold text-white"><TrainFront className="h-4 w-4" />{leg.routeShortName} · {modeNames[leg.mode]}</div>
      <div className="mt-1 text-[11px] text-white/60">{leg.stops[0]?.name} → {leg.stops.at(-1)?.name}</div>
      <div className="text-[11px] text-white/45">{leg.stops.length - 1} halte</div>
    </div>
  );
}
