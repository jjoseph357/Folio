// Test helpers for sync: a device's library kept in memory. Imported by tests only.
import type { PlaylistRecord, ScoreRecord } from '../../types/score';
import { emptyBase, hashText, type SyncBase, type SyncScoreDoc } from './syncCore';
import { runSync, type LocalStore, type SyncTransport } from './syncEngine';

export class Device implements LocalStore {
  scores = new Map<string, ScoreRecord>();
  pdfBytes = new Map<string, Uint8Array>();
  thumbs = new Map<string, string>();
  playlists = new Map<string, PlaylistRecord>();
  tags: string[] = [];
  base: SyncBase = emptyBase();
  /** Each score as of the last sync (for merging). */
  baseDocs = new Map<string, SyncScoreDoc>();
  saves = 0;
  baseIo = {
    load: () => structuredClone(this.base),
    save: (b: SyncBase) => {
      this.base = structuredClone(b);
    },
    loadDoc: async (id: string) => structuredClone(this.baseDocs.get(id) ?? null),
    saveDocs: async (docs: Map<string, SyncScoreDoc | null>) => {
      for (const [id, doc] of docs) {
        if (doc) this.baseDocs.set(id, structuredClone(doc));
        else this.baseDocs.delete(id);
      }
    },
  };

  async listScores() {
    return [...this.scores.values()].map((s) => structuredClone(s));
  }
  async getPdf(id: string) {
    return this.pdfBytes.get(id)?.slice() ?? null;
  }
  async getThumb(id: string) {
    return this.thumbs.get(id) ?? null;
  }
  async saveScore(score: ScoreRecord, pdf: Uint8Array | null) {
    this.saves++;
    const { thumbnailDataUrl, ...rest } = score;
    this.scores.set(score.id, structuredClone(rest));
    if (thumbnailDataUrl) this.thumbs.set(score.id, thumbnailDataUrl);
    if (pdf) this.pdfBytes.set(score.id, pdf.slice());
  }
  async deleteScore(id: string) {
    this.scores.delete(id);
    this.pdfBytes.delete(id);
    this.thumbs.delete(id);
  }
  async setPdfHash(id: string, hash: string) {
    const s = this.scores.get(id);
    if (s) s.pdfHash = hash;
  }
  async fingerprint(bytes: Uint8Array) {
    return `fake:${hashText(Array.from(bytes).join(','))}`;
  }
  async listPlaylists() {
    return [...this.playlists.values()].map((p) => ({ ...p }));
  }
  async savePlaylist(p: PlaylistRecord) {
    this.playlists.set(p.id, { ...p });
  }
  async deletePlaylist(id: string) {
    this.playlists.delete(id);
    for (const s of this.scores.values()) s.playlistIds = s.playlistIds.filter((x) => x !== id);
  }
  getTags() {
    return [...this.tags];
  }
  addTags(tags: string[]) {
    this.tags.push(...tags);
  }
  removeTags(tags: string[]) {
    this.tags = this.tags.filter((t) => !tags.includes(t));
  }

  /** Imports a score as the app would (stamped now). */
  add(id: string, title: string, pdf: number[], extra: Partial<ScoreRecord> = {}, at = 1000) {
    this.scores.set(id, makeScore(id, title, { updatedAt: at, addedAt: at, ...extra }));
    this.pdfBytes.set(id, new Uint8Array(pdf));
    this.thumbs.set(id, `data:image/jpeg;base64,${id}`);
  }
  /** Edits a score as the app would. */
  edit(id: string, change: Partial<ScoreRecord>, at: number) {
    const s = this.scores.get(id)!;
    this.scores.set(id, { ...s, ...change, updatedAt: at });
  }
  sync(cloud: SyncTransport & { clock: number }, extra: Parameters<typeof runSync>[3] = {}) {
    return runSync(cloud, this, this.baseIo, { now: () => cloud.clock, ...extra });
  }
  titles() {
    return [...this.scores.values()].map((s) => s.title).sort();
  }
}

export function makeScore(id: string, title: string, extra: Partial<ScoreRecord> = {}): ScoreRecord {
  return {
    id,
    title,
    composer: '',
    arranger: '',
    artist: '',
    instrumentation: '',
    tags: [],
    favorite: false,
    playlistIds: [],
    pageCount: 4,
    addedAt: 1000,
    lastOpenedAt: 0,
    lastCursor: 0,
    layout: { pagesPerView: 1, flipStep: 1, orientation: 'horizontal', flipOrder: null },
    annotations: { strokes: [], stickers: [], textLabels: [] },
    jumpMarkers: [],
    annotationsVisible: true,
    jumpMarkersVisible: true,
    practiceLog: [],
    sourceKind: 'pdf',
    ...extra,
  };
}
