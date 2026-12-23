import { TimingOffsetLimit } from "./TimingSettings.ts";

type Songs = Map<string, Map<string, number>>;
const key = "JustEnoughLyrics/SongOffsets";

// Three decimals (1 ms), and never a negative zero.
const round = (value: number) => Number(value.toFixed(3)) || 0;
const limit = (value: number) => Math.max(-TimingOffsetLimit, Math.min(TimingOffsetLimit, value));
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export const StepSongOffset = (value: number, delta: number) => limit(round(value + delta));

export function ParseSongOffset(text: string): number | undefined {
  const match = /^([+\-\u2212]?)(\d+\.?\d*|\.\d+)\s*s?$/.exec(text.trim());
  if (!match) return undefined;
  const value = Number(match[2]);
  if (value > TimingOffsetLimit) return undefined;
  return round(match[1] && match[1] !== "+" ? -value : value);
}

export function FormatSongOffset(value: number) {
  const rounded = round(value);
  return `${rounded < 0 ? "\u2212" : rounded > 0 ? "+" : ""}${Math.abs(rounded)}`;
}

// Seconds per song URI and lyrics provider, positive = lyrics later. These are
// added to the timing settings and survive every lyrics cache clear.
export function CreateSongOffsets(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">) {
  let songs: Songs | undefined;
  let readOnly = false;
  const listeners = new Set<() => void>();
  const publish = () => { for (const listener of listeners) listener(); };
  const read = () => {
    if (songs) return songs;
    let saved: any;
    try { saved = JSON.parse(storage.getItem(key) || "null"); } catch { /* No offsets */ }
    readOnly = saved?.version !== undefined && saved.version !== 1;
    const loaded: Songs = new Map();
    if (saved?.version === 1 && isRecord(saved.songs)) for (const [uri, entry] of Object.entries(saved.songs)) {
      if (!uri || !isRecord(entry)) continue;
      const providers = new Map<string, number>();
      for (const [provider, value] of Object.entries(entry)) {
        if (!provider || typeof value !== "number" || !(Math.abs(value) <= TimingOffsetLimit)) continue;
        const seconds = round(value);
        if (seconds) providers.set(provider, seconds);
      }
      if (providers.size) loaded.set(uri, providers);
    }
    return songs = loaded;
  };
  const writable = () => {
    const current = read();
    if (readOnly) throw new Error("Song offsets require a newer version.");
    return current;
  };
  return {
    get: (uri: string | undefined, provider: string | undefined) => uri && provider ? read().get(uri)?.get(provider) ?? 0 : 0,
    count: () => read().size,
    isReadOnly: () => { read(); return readOnly; },
    set: (uri: string, provider: string, seconds: number) => {
      const current = writable();
      if (!uri || !provider || !Number.isFinite(seconds)) throw new Error("Invalid song offset.");
      const value = round(limit(seconds));
      if (value === (current.get(uri)?.get(provider) ?? 0)) return;
      const next: Songs = new Map(current), providers = new Map(current.get(uri));
      if (value) providers.set(provider, value); else providers.delete(provider);
      if (providers.size) next.set(uri, providers); else next.delete(uri);
      // fromEntries defines own properties, so no key can reach a prototype.
      storage.setItem(key, JSON.stringify({ version: 1, songs: Object.fromEntries([...next].map(([song, entry]) => [song, Object.fromEntries(entry)])) }));
      songs = next;
      publish();
    },
    clear: () => {
      if (!writable().size) return;
      storage.removeItem(key);
      songs = new Map();
      publish();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const SongOffsets = CreateSongOffsets({
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: key => localStorage.removeItem(key),
});
