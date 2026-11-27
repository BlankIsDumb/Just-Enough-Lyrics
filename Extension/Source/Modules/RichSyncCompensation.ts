import type { Lyrics } from "@Universal/Types/Lyrics.ts";
import type { RichSyncSettings } from "../../Spices/Spicetify/Services/Player/ProviderSettings.ts";
import { DeriveCueCandidates, GetLyricDocument, HoldsRichSyncGap } from "./LyricDocument.ts";

type Analysis = { hasWordTiming: boolean; segmentsPerLine: number; gaps: ReturnType<typeof DeriveCueCandidates>; projection?: Lyrics };
const analysisCache = new WeakMap<Lyrics, Analysis>();

function Analyze(lyrics: Lyrics): Analysis {
  const cached = analysisCache.get(lyrics);
  if (cached) return cached;
  const document = GetLyricDocument(lyrics);
  let segments = 0, lines = 0;
  for (const group of document.groups) {
    const starts = new Set<number>();
    for (const voice of group.voices) for (const span of voice.spans) {
      if (span.Text.trim()) starts.add(Math.round(span.start! * 1000));
    }
    if (starts.size) { segments += starts.size; lines++; }
  }
  const result = { hasWordTiming: document.precision === "word", segmentsPerLine: lines ? segments / lines : Infinity, gaps: DeriveCueCandidates(document) };
  analysisCache.set(lyrics, result);
  return result;
}

const Eligible = (lyrics: Lyrics) => lyrics.Type !== "Static" &&
  ["Musixmatch", "LRCLIB", "Spotify"].includes(lyrics.Source?.Provider ?? "");
const FallsBackToLine = (analysis: Analysis, settings: RichSyncSettings) =>
  analysis.hasWordTiming && analysis.segmentsPerLine < settings.minimumSegmentsPerLine;

function ShouldHold(analysis: Analysis, line: boolean, settings: RichSyncSettings) {
  // Whole-line syllable wrappers are line sync too. The toggle only adds holds
  // for passing rich sync; resolution and the source's word precision stay intact.
  return (!analysis.hasWordTiming || line || settings.holdWordSync) && settings.holdSeconds > 0 &&
    analysis.gaps.some(gap => HoldsRichSyncGap(gap, settings.holdSeconds));
}

function Project<T extends Lyrics>(lyrics: T, analysis: Analysis, line: boolean, holdSeconds?: number): T {
  if (!holdSeconds && !line) return lyrics;
  const source = lyrics.Source!;
  const effectiveWordSync = line ? false : source.HasWordSync;
  const previous = analysis.projection as T | undefined;
  if (previous && previous.Source?.HasWordSync === effectiveWordSync && previous.Source?.RichSyncHoldSeconds === holdSeconds) return previous;
  // Keep the timed spans and cache key for conversions, seeks and cue timing.
  // Only the selected view of the source changes its effective precision.
  const projected = { ...lyrics, Source: { ...source, HasWordSync: effectiveWordSync, RichSyncHoldSeconds: holdSeconds } };
  analysis.projection = projected;
  return projected;
}

export function SelectCompensatedLyrics<T extends Lyrics>(ranked: readonly T[], settings: RichSyncSettings, manualProvider?: string): T | undefined {
  const pinned = manualProvider && ranked.find(lyrics => lyrics.Source?.Provider === manualProvider);
  const winner = pinned || ranked[0];
  const source = winner?.Source;
  if (!winner || !source || !Eligible(winner) || !(settings.holdSeconds || settings.minimumSegmentsPerLine)) return winner;

  const analysis = Analyze(winner);
  const line = FallsBackToLine(analysis, settings);
  const hold = ShouldHold(analysis, line, settings);
  if (hold && !pinned) {
    // Candidates are already ranked. Yield only to a source that keeps word
    // precision, then apply its own gap rule without switching again.
    const other = ranked.find(lyrics => lyrics.Source?.Provider !== source.Provider && lyrics.Source?.HasWordSync &&
      lyrics.Source.UniqueTimings >= source.UniqueTimings &&
      (!Eligible(lyrics) || !FallsBackToLine(Analyze(lyrics), settings)));
    if (other) {
      if (!Eligible(other)) return other;
      const otherAnalysis = Analyze(other);
      return Project(other, otherAnalysis, false, ShouldHold(otherAnalysis, false, settings) ? settings.holdSeconds : undefined);
    }
  }
  return Project(winner, analysis, line, hold ? settings.holdSeconds : undefined);
}
