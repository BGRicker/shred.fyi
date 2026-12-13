import { Chord, Scale, Note } from 'tonal';

// ── Types ──────────────────────────────────────────────────────────────────

export interface ChordDegree {
  /** Circle position 0–6 (I–VII) */
  position: number;
  /** Interval label: "1", "b3", "5", "b7", etc. */
  label: string;
  /** Actual note name: "C", "Eb", "F#", etc. */
  note: string;
}

export interface ParsedChord {
  symbol: string;
  root: string;
  degrees: ChordDegree[];
}

export interface ScaleMatch {
  name: string;
  root: string;
  overlap: number; // 0–1
  matchedNotes: string[];
  outsideNotes: string[];
  scaleNotes: string[]; // full ordered scale notes
  scaleDegrees: string[]; // degree labels e.g. "1","2","b3"...
  scaleIntervals: string[]; // raw tonal intervals e.g. "1P","2M","3m"...
}

// ── Degree position mapping ────────────────────────────────────────────────
// Maps tonal interval string → circle position (0=I … 6=VII) + display label

const INTERVAL_TO_DEGREE: Record<string, { position: number; label: string }> = {
  '1P': { position: 0, label: '1' },
  '2m': { position: 1, label: 'b2' },
  '2M': { position: 1, label: '2' },
  '3m': { position: 2, label: 'b3' },
  '3M': { position: 2, label: '3' },
  '3A': { position: 2, label: '#3' },
  '4P': { position: 3, label: '4' },
  '4A': { position: 3, label: '#4' },
  '5d': { position: 4, label: 'b5' },
  '5P': { position: 4, label: '5' },
  '5A': { position: 4, label: '#5' },
  '6m': { position: 5, label: 'b6' },
  '6M': { position: 5, label: '6' },
  '7d': { position: 6, label: 'bb7' },
  '7m': { position: 6, label: 'b7' },
  '7M': { position: 6, label: '7' },
  '8P': { position: 0, label: '1' },
  // Extensions that map back to base position
  '9m': { position: 1, label: 'b9' },
  '9M': { position: 1, label: '2' },
  '9A': { position: 1, label: '#9' },
  '11P': { position: 3, label: '4' },
  '11A': { position: 3, label: '#4' },
  '13m': { position: 5, label: 'b6' },
  '13M': { position: 5, label: '6' },
};

// Preferred enharmonic names for display (flats for flat keys feel, sharps otherwise)
function normalizeNote(note: string): string {
  const enharmonics: Record<string, string> = {
    'Cb': 'B', 'Db': 'C#', 'Eb': 'D#', 'Fb': 'E', 'Gb': 'F#', 'Ab': 'G#', 'Bb': 'A#',
  };
  return enharmonics[note] ?? note;
}

// Chromatic pitch class 0–11 for enharmonic comparison
function pitchClass(note: string): number {
  const pc = Note.chroma(note);
  return pc ?? -1;
}

// ── Chord parsing ──────────────────────────────────────────────────────────

export function parseChord(symbol: string): ParsedChord | null {
  if (!symbol.trim()) return null;

  // Normalize common alternate notations
  // Δ/△/∆ → maj7, but only when NOT already followed by a digit (CΔ9 → Cmaj9, not Cmaj79)
  const normalized = symbol
    .replace(/[Δ△∆](?!\d)/g, 'maj7')
    .replace(/[Δ△∆](?=\d)/g, 'maj')
    .replace(/°/g, 'dim')
    .replace(/ø7?/g, 'm7b5')
    .replace(/−/g, 'm');

  const chord = Chord.get(normalized);
  if (chord.empty || !chord.tonic || chord.notes.length === 0) return null;

  const degrees: ChordDegree[] = [];
  const usedPositions = new Set<number>();

  chord.intervals.forEach((interval, i) => {
    const mapping = INTERVAL_TO_DEGREE[interval];
    if (!mapping) return;

    // If two intervals map to same position (e.g. #3 and 4), skip the later one
    if (usedPositions.has(mapping.position)) return;
    usedPositions.add(mapping.position);

    degrees.push({
      position: mapping.position,
      label: mapping.label,
      note: chord.notes[i] ?? '',
    });
  });

  // Sort by position
  degrees.sort((a, b) => a.position - b.position);

  return { symbol: chord.symbol || normalized, root: chord.tonic, degrees };
}

// ── Scale matching ─────────────────────────────────────────────────────────

// Scales to search — a focused but comprehensive list
// Ordered common→exotic; sort priority uses index in this array
const SCALE_TYPES = [
  // Core diatonic + pentatonic (every musician knows these)
  'major', 'minor', 'major pentatonic', 'minor pentatonic', 'blues',
  // Modes (well-known)
  'dorian', 'phrygian', 'lydian', 'mixolydian', 'locrian',
  // Jazz fundamentals
  'melodic minor', 'harmonic minor', 'harmonic major',
  'whole tone', 'diminished', 'half-whole diminished',
  // Jazz modes (intermediate)
  'lydian dominant', 'altered', 'phrygian dominant',
  'dorian b2', 'lydian augmented', 'mixolydian b6', 'locrian #2', 'super locrian',
  // Bebop
  'bebop major', 'bebop dominant', 'bebop minor', 'bebop dorian',
  // Exotic / world
  'double harmonic major', 'hungarian minor', 'hungarian major',
  'neapolitan minor', 'neapolitan major', 'lydian #2',
];

const ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

export function findScaleMatches(chordNotes: string[], topN = 3, preferredRoot?: string): ScaleMatch[] {
  if (chordNotes.length === 0) return [];

  const chordPCs = chordNotes.map(pitchClass).filter(pc => pc >= 0);
  const results: ScaleMatch[] = [];

  for (const root of ROOTS) {
    for (const scaleType of SCALE_TYPES) {
      const scale = Scale.get(`${root} ${scaleType}`);
      if (!scale.notes || scale.notes.length === 0) continue;

      const scalePCs = new Set(scale.notes.map(pitchClass).filter(pc => pc >= 0));

      const matched: string[] = [];
      const outside: string[] = [];

      for (let i = 0; i < chordNotes.length; i++) {
        const pc = chordPCs[i];
        if (pc < 0) continue;
        if (scalePCs.has(pc)) {
          matched.push(chordNotes[i]);
        } else {
          outside.push(chordNotes[i]);
        }
      }

      const overlap = chordPCs.length > 0 ? matched.length / chordPCs.length : 0;
      if (overlap === 0) continue;

      // Degree labels for a 7-note scale: 1 2 b3/3 4 #4/b5/5 b6/6 b7/7
      const scaleIntervals = scale.intervals ?? [];
      const scaleDegrees = scaleIntervals.map(iv => INTERVAL_TO_DEGREE[iv]?.label ?? iv);

      results.push({
        name: scale.name,
        root,
        overlap,
        matchedNotes: matched,
        outsideNotes: outside,
        scaleNotes: scale.notes,
        scaleDegrees,
        scaleIntervals,
      });
    }
  }

  // Sort: perfect matches first, then by overlap desc, then by scale type priority
  results.sort((a, b) => {
    if (b.overlap !== a.overlap) return b.overlap - a.overlap;
    // Exact match: "C major" = root + " " + type
    const aIdx = SCALE_TYPES.findIndex(t => a.name === `${a.root} ${t}`);
    const bIdx = SCALE_TYPES.findIndex(t => b.name === `${b.root} ${t}`);
    const ai = aIdx === -1 ? SCALE_TYPES.length : aIdx;
    const bi = bIdx === -1 ? SCALE_TYPES.length : bIdx;
    return ai - bi;
  });

  // Deduplicate by note set (enharmonic equivalents produce duplicate matches)
  const seen = new Set<string>();
  const deduped: ScaleMatch[] = [];
  for (const match of results) {
    const key = `${match.overlap}:${match.name}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(match);
    }
  }

  // Sort perfect matches: preferred-root first (by pitch class), then by SCALE_TYPES index
  const preferredPC = preferredRoot != null ? pitchClass(preferredRoot) : -1;
  const perfect = deduped.filter(m => m.overlap === 1);
  if (preferredPC >= 0) {
    perfect.sort((a, b) => {
      const aIsRoot = pitchClass(a.root) === preferredPC ? 0 : 1;
      const bIsRoot = pitchClass(b.root) === preferredPC ? 0 : 1;
      if (aIsRoot !== bIsRoot) return aIsRoot - bIsRoot;
      const aIdx = SCALE_TYPES.findIndex(t => a.name === `${a.root} ${t}`);
      const bIdx = SCALE_TYPES.findIndex(t => b.name === `${b.root} ${t}`);
      return (aIdx === -1 ? SCALE_TYPES.length : aIdx) - (bIdx === -1 ? SCALE_TYPES.length : bIdx);
    });
  }
  const partial = deduped.filter(m => m.overlap < 1).slice(0, topN);

  return [...perfect.slice(0, 6), ...partial];
}

// ── Roman numeral analysis ────────────────────────────────────────────────

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

// Map interval → diatonic degree number (1-based), ignoring accidentals
const INTERVAL_TO_DIATONIC: Record<string, number> = {
  '1P': 1, '2m': 2, '2M': 2, '2A': 2,
  '3m': 3, '3M': 3, '3A': 3,
  '4P': 4, '4A': 4, '4d': 4,
  '5d': 5, '5P': 5, '5A': 5,
  '6m': 6, '6M': 6, '6A': 6,
  '7d': 7, '7m': 7, '7M': 7,
};

export function chordDegreeInScale(chordRoot: string, scaleNotes: string[], scaleIntervals?: string[]): string | null {
  const rootPC = pitchClass(chordRoot);
  if (rootPC < 0) return null;
  const idx = scaleNotes.findIndex(n => pitchClass(n) === rootPC);
  if (idx < 0) return null;
  if (scaleIntervals) {
    const iv = scaleIntervals[idx];
    const deg = iv ? INTERVAL_TO_DIATONIC[iv] : undefined;
    return deg ? ROMAN[deg - 1] ?? null : null;
  }
  return ROMAN[idx] ?? null;
}

// ── Scale → circle position map ───────────────────────────────────────────

/**
 * Maps each circle position (0–6) to the note at that degree in the given scale.
 * Uses INTERVAL_TO_DIATONIC so augmented intervals (e.g. 2A in Hungarian major)
 * are placed correctly. Gaps (pentatonic missing degrees) stay absent.
 */
export function scaleToCircleMap(match: ScaleMatch): Map<number, string> {
  const map = new Map<number, string>();
  const matchedPCs = new Set(match.matchedNotes.map(pitchClass).filter(pc => pc >= 0));
  match.scaleNotes.forEach((note, i) => {
    const interval = match.scaleIntervals[i];
    const diatonic = INTERVAL_TO_DIATONIC[interval]; // 1-based, covers augmented intervals
    if (diatonic != null) {
      const position = diatonic - 1; // convert to 0-based circle position
      const pc = pitchClass(note);
      const isChordTone = matchedPCs.has(pc);
      if (!map.has(position)) {
        map.set(position, note);
      } else if (isChordTone) {
        const existing = map.get(position)!;
        const existingIsChordTone = matchedPCs.has(pitchClass(existing));
        if (existingIsChordTone) {
          // Both notes are chord tones at this degree (e.g. Eb and E at III for C7#9
          // half-whole diminished) — show both so neither disappears from the diagram
          map.set(position, `${existing}/${note}`);
        } else {
          // New is chord tone, existing is not — replace (prefer chord tone)
          map.set(position, note);
        }
      }
      // If neither the existing nor the new note is a chord tone, first-wins is fine
    }
  });
  return map;
}

// ── Shared notes ───────────────────────────────────────────────────────────

export function findSharedNotes(notesA: string[], notesB: string[]): Set<number> {
  const pcsB = new Set(notesB.map(pitchClass).filter(pc => pc >= 0));
  const shared = new Set<number>();
  for (const note of notesA) {
    const pc = pitchClass(note);
    if (pc >= 0 && pcsB.has(pc)) shared.add(pc);
  }
  return shared;
}
