export type SpreadOrientation = 'horizontal' | 'vertical';

export interface LayoutConfig {
  pagesPerView: number;
  flipStep: number;
  orientation: SpreadOrientation;
  flipOrder: number[] | null;
}

export type JumpButtonSize = 'sm' | 'md' | 'lg' | 'xl';
export type JumpButtonShape = 'pill' | 'rounded' | 'square' | 'circle' | 'tag';

export interface JumpMarker {
  id: string;
  sourcePage: number;
  x: number;
  y: number;
  label: string;
  targetPage: number;
  targetSequenceIndex?: number | null;
  color: string;
  /** Text color inside the jump button (defaults to '#ffffff') */
  textColor?: string;
  /** Background fill opacity 0.15..1 (defaults to 0.96) */
  opacity?: number;
  /** Legacy discrete size preset (kept for backward compatibility) */
  size?: JumpButtonSize;
  /** Fine-grained size multiplier 0.5..2.0 (defaults to 1.0) */
  sizeScale?: number;
  shape?: JumpButtonShape;
  /** Whether to show the "p. X" target page badge (defaults to true) */
  showTargetPage?: boolean;
  /** Outline color (null = no outline, defaults to '#ffffff') */
  borderColor?: string | null;
  /** Outline thickness in px 0..6 (defaults to 2) */
  borderWidth?: number;
}

export interface SpreadSlot {
  sequenceIndex: number;
  pageNumber: number;
}

export interface SpreadView {
  cursor: number;
  slots: SpreadSlot[];
  sequenceLen: number;
  maxCursor: number;
  canPrev: boolean;
  canNext: boolean;
}

export interface JumpResult {
  newCursor: number;
  targetPage: number;
  previousCursor: number;
}

export interface PrefetchPlan {
  pagesByPriority: number[];
  keepAlive: number[];
}

export type StrokeTool = 'pen' | 'pencil' | 'highlighter';
export type InkLayer = 'behind' | 'over';

export interface InkPoint {
  x: number;
  y: number;
  pressure: number;
}

export interface InkStroke {
  id: string;
  page: number;
  tool: StrokeTool;
  color: string;
  width: number;
  opacity: number;
  /** 'behind' (default multiply blend behind black notes) or 'over' (opaque above score) */
  layer?: InkLayer;
  /** What erasing left of one stroke: its pieces share this, and are painted as one layer. */
  partOf?: string;
  points: InkPoint[];
}

export interface StickerItem {
  id: string;
  page: number;
  symbol: string;
  label: string;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  color: string;
}

export type TextLabelBgShape = 'none' | 'rounded' | 'pill' | 'square';
export type TextLabelFontFamily = 'sans' | 'serif' | 'rounded' | 'hand' | 'mono' | 'condensed';

export const TEXT_FONT_OPTIONS: Array<{
  id: TextLabelFontFamily;
  label: string;
  css: string;
}> = [
  {
    id: 'sans',
    label: 'Clean Sans',
    css: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", sans-serif',
  },
  {
    id: 'serif',
    label: 'Classical Serif',
    css: 'Georgia, "Iowan Old Style", "Times New Roman", serif',
  },
  {
    id: 'rounded',
    label: 'Rounded',
    css: 'ui-rounded, "SF Pro Rounded", "Trebuchet MS", "Arial Rounded MT Bold", sans-serif',
  },
  {
    id: 'hand',
    label: 'Handwritten',
    css: '"Marker Felt", "Noteworthy", "Bradley Hand", "Segoe Print", "Comic Sans MS", cursive',
  },
  {
    id: 'mono',
    label: 'Typewriter',
    css: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  },
  {
    id: 'condensed',
    label: 'Stage Bold',
    css: '"Avenir Next Condensed", "Arial Narrow", "Franklin Gothic Medium", sans-serif',
  },
];

export function getTextLabelFontCss(fontFamily?: TextLabelFontFamily): string {
  return (
    TEXT_FONT_OPTIONS.find((f) => f.id === fontFamily)?.css ?? TEXT_FONT_OPTIONS[0].css
  );
}

export interface TextLabelItem {
  id: string;
  page: number;
  x: number;
  y: number;
  text: string;
  /** Font typeface preset (defaults to 'sans' for legacy labels) */
  fontFamily?: TextLabelFontFamily;
  /** Visual font scale in logical pt (10..48), scaled proportionally with page width */
  fontSize: number;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  textColor: string;
  textOutlineColor: string | null;
  bgColor: string | null;
  bgOpacity: number;
  bgShape: TextLabelBgShape;
  borderColor: string | null;
  borderWidth: number;
}

export interface PageAnnotations {
  strokes: InkStroke[];
  stickers: StickerItem[];
  textLabels?: TextLabelItem[];
}

export interface PageDimension {
  page: number;
  width: number;
  height: number;
}

export interface PdfInfo {
  pageCount: number;
  pages: PageDimension[];
}

export interface ExportOptions {
  includeAnnotations: boolean;
  customPageOrder: number[] | null;
}

export type AnnotationMode =
  | 'off'
  | 'pen'
  | 'pencil'
  | 'highlighter'
  | 'eraser'
  | 'sticker'
  | 'text'
  | 'jump';

export interface PlaylistRecord {
  id: string;
  name: string;
  color: string;
  createdAt: number;
}

export type MetronomeSound = 'woodblock' | 'mechanical' | 'click' | 'rimshot' | 'soft';
export type BeatAccent = 'accent' | 'normal' | 'muted';

/** 'grouped' clicks the dotted beats of a compound meter (12/8 in 4); 'each' clicks every note. */
export type MeterCount = 'grouped' | 'each';

export interface TimeSignature {
  top: number;
  bottom: number;
  /** Only for compound meters such as 6/8, 9/8 and 12/8. */
  count?: MeterCount;
}

export interface MetronomeConfig {
  bpm: number;
  beatsPerMeasure: number;
  beatPattern: BeatAccent[];
  subdivision: 1 | 2 | 3 | 4;
  sound: MetronomeSound;
  volume: number;
  visualFlash: boolean;
  /** Missing in configs saved before time signatures; see meterOf(). */
  timeSignature?: TimeSignature;
}

export interface PracticeAttempt {
  id: string;
  bpm: number;
  success: boolean;
  troubleMeasure?: string;
  timestamp: number;
  sessionId: string;
}

export const DEFAULT_METRONOME: MetronomeConfig = {
  bpm: 88,
  beatsPerMeasure: 4,
  beatPattern: ['accent', 'normal', 'normal', 'normal'],
  subdivision: 1,
  sound: 'woodblock',
  volume: 0.75,
  visualFlash: false,
};

/** Optional, less common details about a score ("More details" in the editor). */
export interface ScoreDetails {
  key?: string;
  /** Opus or catalog number, e.g. "Op. 28 No. 4", "BWV 846". */
  catalog?: string;
  /** Printed tempo marking, e.g. "Allegro moderato". */
  tempo?: string;
  /** Printed metronome mark in beats per minute; the metronome starts here. */
  metronomeMark?: number;
  /** Voicing or forces, e.g. "SATB", "Piano 4 hands". */
  scoring?: string;
  year?: string;
  publisher?: string;
  editor?: string;
}

export type RecordingKind = 'reference' | 'play-along' | 'backing';

/** A recording of the score on YouTube. Only where it is, never the sound itself. */
export interface ScoreRecording {
  id: string;
  youtubeId: string;
  /** What the player called it, or YouTube's own title once it was opened. */
  title?: string;
  kind: RecordingKind;
  /** Where to start, in seconds. */
  startSec?: number;
  /** The part to repeat, in seconds: both or neither. */
  loopStart?: number;
  loopEnd?: number;
  /** Repeat was left on: for that part, or for all of it without one. */
  repeat?: boolean;
  addedAt: number;
}

export interface ScoreRecord {
  id: string;
  title: string;
  composer: string;
  arranger: string;
  artist: string;
  instrumentation: string;
  details?: ScoreDetails;
  tags: string[];
  favorite: boolean;
  playlistIds: string[];
  pageCount: number;
  addedAt: number;
  lastOpenedAt: number;
  lastCursor: number;
  thumbnailDataUrl?: string;
  layout: LayoutConfig;
  annotations: PageAnnotations;
  jumpMarkers: JumpMarker[];
  annotationsVisible: boolean;
  jumpMarkersVisible?: boolean;
  metronome?: MetronomeConfig;
  /** Missing when there are none. */
  recordings?: ScoreRecording[];
  practiceLog: PracticeAttempt[];
  sourceKind: 'pdf' | 'images' | 'demo' | 'imslp' | 'cloud' | 'shared';
  /** Fingerprint of the PDF bytes (see fingerprintPdf); missing on scores imported before it. */
  pdfHash?: string;
  /** When this device last saved the record (any change); sync uses it to settle conflicts. */
  updatedAt?: number;
}

/** By mark (services/scoreMarks.ts): last opened, favorite, recently played. */
export type MarkColors = Partial<Record<'l' | 'f' | 'r', string>>;

export interface AppSettings {
  recentLimit: number;
  googleClientId: string;
  dropboxAppKey: string;
  /** Colored borders on the library's cards (Themes window). */
  markFavorites: boolean;
  markRecent: boolean;
  markLastOpened: boolean;
  /** The same three on the overview beside the library. */
  markOverview: boolean;
  /** Colors of your own for them (#rrggbb), in place of the theme's. */
  markColors: MarkColors;
  /** The "Sync paused" button was put away; the Cloud button's dot still shows it. */
  hideSyncPaused: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  recentLimit: 6,
  googleClientId: '',
  dropboxAppKey: '',
  markFavorites: true,
  markRecent: true,
  markLastOpened: true,
  markOverview: true,
  markColors: {},
  hideSyncPaused: false,
};

export const SUGGESTED_TAGS = [
  'Chopin',
  'Ragtime',
  'Jazz',
  'Romantic',
  'Classical',
  'Baroque',
  'Pop',
  'Vocals',
  'Solo Piano',
  'Violin + Piano',
  'Chamber',
  'Film Score',
  'Sight Reading',
];

export interface StickerPreset {
  symbol: string;
  label: string;
  category: 'dynamics' | 'navigation' | 'articulation' | 'fingerings';
}

export const STICKER_PRESETS: StickerPreset[] = [
  { symbol: 'pp', label: 'Pianissimo', category: 'dynamics' },
  { symbol: 'p', label: 'Piano', category: 'dynamics' },
  { symbol: 'mp', label: 'Mezzo Piano', category: 'dynamics' },
  { symbol: 'mf', label: 'Mezzo Forte', category: 'dynamics' },
  { symbol: 'f', label: 'Forte', category: 'dynamics' },
  { symbol: 'ff', label: 'Fortissimo', category: 'dynamics' },
  { symbol: 'sfz', label: 'Sforzando', category: 'dynamics' },
  { symbol: 'cresc.', label: 'Crescendo', category: 'dynamics' },
  { symbol: 'dim.', label: 'Diminuendo', category: 'dynamics' },
  { symbol: 'rit.', label: 'Ritardando', category: 'dynamics' },
  { symbol: 'a tempo', label: 'A Tempo', category: 'dynamics' },
  { symbol: '𝄋', label: 'Segno', category: 'navigation' },
  { symbol: '⌖', label: 'Coda', category: 'navigation' },
  { symbol: '𝄐', label: 'Fermata', category: 'articulation' },
  { symbol: '∨', label: 'Breath / Up-bow', category: 'articulation' },
  { symbol: '∏', label: 'Down-bow', category: 'articulation' },
  { symbol: '♯', label: 'Sharp', category: 'articulation' },
  { symbol: '♭', label: 'Flat', category: 'articulation' },
  { symbol: '♮', label: 'Natural', category: 'articulation' },
  { symbol: '1', label: 'Finger 1', category: 'fingerings' },
  { symbol: '2', label: 'Finger 2', category: 'fingerings' },
  { symbol: '3', label: 'Finger 3', category: 'fingerings' },
  { symbol: '4', label: 'Finger 4', category: 'fingerings' },
  { symbol: '5', label: 'Finger 5', category: 'fingerings' },
];

export function clampFlipStep(pagesPerView: number, flipStep: number): number {
  const ppv = Math.max(1, Math.min(6, Math.round(pagesPerView)));
  return Math.max(1, Math.min(ppv, Math.round(flipStep)));
}
