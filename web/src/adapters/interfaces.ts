/**
 * Extension seams designed for Phase 2 integrations without refactoring the Phase 1 core:
 *  - CloudStorageAdapter: Google Drive, Dropbox, iCloud/OneDrive import & export
 *  - ScoreCatalogAdapter: IMSLP search & direct PDF download
 *  - HandsFreeTriggerAdapter: On-device Camera gesture & Microphone page-turn triggers
 */

export interface CloudFileEntry {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes?: number;
  modifiedAt?: number;
}

export interface CloudStorageAdapter {
  readonly providerId: 'google-drive' | 'dropbox' | 'local';
  readonly displayName: string;
  isConnected(): Promise<boolean>;
  connect(): Promise<void>;
  listScores(query?: string): Promise<CloudFileEntry[]>;
  downloadFile(fileId: string): Promise<Uint8Array>;
  uploadFile(name: string, data: Uint8Array, mimeType: string): Promise<string>;
}

export interface CatalogSearchResult {
  id: string;
  title: string;
  composer: string;
  edition?: string;
  downloadUrl: string;
  pageCount?: number;
}

export interface ScoreCatalogAdapter {
  readonly catalogId: 'imslp';
  search(query: string): Promise<CatalogSearchResult[]>;
  downloadPdf(result: CatalogSearchResult): Promise<Uint8Array>;
}

export type HandsFreeMode = 'camera' | 'microphone';
export type HandsFreeEvent = 'next-page' | 'prev-page';

export interface HandsFreeTriggerAdapter {
  readonly mode: HandsFreeMode;
  isSupported(): boolean;
  start(onTrigger: (event: HandsFreeEvent) => void): Promise<void>;
  stop(): Promise<void>;
}
