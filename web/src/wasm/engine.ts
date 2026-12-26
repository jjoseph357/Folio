import initWasm, * as wasm from '../wasm-pkg/folio_wasm';
import { drawMarkPictures } from '../engine/markPictures';
import type {
  ExportOptions,
  InkPoint,
  InkStroke,
  JumpMarker,
  JumpResult,
  LayoutConfig,
  PageAnnotations,
  PdfInfo,
  PrefetchPlan,
  SpreadView,
} from '../types/score';

let initialized: Promise<void> | null = null;

export function ensureFolioEngine(): Promise<void> {
  if (!initialized) {
    initialized = initWasm().then(() => undefined);
  }
  return initialized;
}

export function visibleSpread(
  totalPages: number,
  config: LayoutConfig,
  cursor: number,
): SpreadView {
  return wasm.visible_spread(totalPages, config, cursor) as SpreadView;
}

export function stepForward(
  totalPages: number,
  config: LayoutConfig,
  cursor: number,
): number {
  return wasm.step_forward(totalPages, config, cursor);
}

export function stepBackward(
  totalPages: number,
  config: LayoutConfig,
  cursor: number,
): number {
  return wasm.step_backward(totalPages, config, cursor);
}

export function resolveJump(
  totalPages: number,
  config: LayoutConfig,
  currentCursor: number,
  marker: JumpMarker,
): JumpResult {
  return wasm.resolve_jump(totalPages, config, currentCursor, marker) as JumpResult;
}

export function computePrefetchPlan(
  totalPages: number,
  config: LayoutConfig,
  cursor: number,
  markers: JumpMarker[],
  maxCachePages: number,
): PrefetchPlan {
  return wasm.compute_prefetch_plan(
    totalPages,
    config,
    cursor,
    markers,
    maxCachePages,
  ) as PrefetchPlan;
}

export function smoothStroke(points: InkPoint[], subdivisions = 2): InkPoint[] {
  return wasm.smooth_stroke(points, subdivisions) as InkPoint[];
}

export function hitTestStrokes(
  strokes: InkStroke[],
  page: number,
  x: number,
  y: number,
  radius: number,
  aspectRatio: number,
): string[] {
  return wasm.hit_test_strokes(strokes, page, x, y, radius, aspectRatio) as string[];
}

export function inspectPdf(pdfBytes: Uint8Array): PdfInfo {
  return wasm.inspect_pdf(pdfBytes) as PdfInfo;
}

/** A copy of the PDF with ink, stamps and text labels on its pages. */
export function exportAnnotatedPdf(
  pdfBytes: Uint8Array,
  annotations: PageAnnotations,
  options: ExportOptions,
): Uint8Array {
  const shown = options.includeAnnotations;
  const { pixels, ...pictures } = drawMarkPictures(
    shown ? annotations.stickers : [],
    shown ? (annotations.textLabels ?? []) : [],
  );
  return wasm.export_annotated_pdf(pdfBytes, { strokes: annotations.strokes }, pictures, pixels, options);
}

export function generateDemoScorePdf(): Uint8Array {
  return wasm.generate_demo_score_pdf();
}
