import { apiUrl } from './apiBase';

export interface ImslpSearchItem {
  pageTitle: string;
  workTitle: string;
  composer: string;
  snippet: string;
  pageUrl: string;
}

export interface ImslpFileItem {
  imslpId?: string | null;
  fileName: string;
  displayName: string;
  sizeLabel?: string | null;
  pagesLabel?: string | null;
  downloads: number;
  rating?: number | null;
  ratingCount: number;
  directUrl: string;
}

export async function searchImslp(query: string): Promise<ImslpSearchItem[]> {
  const res = await fetch(apiUrl(`/api/imslp/search?q=${encodeURIComponent(query)}`));
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'IMSLP search failed');
  }
  return (data.results ?? []) as ImslpSearchItem[];
}

export async function fetchImslpWorkFiles(pageTitle: string): Promise<ImslpFileItem[]> {
  const res = await fetch(apiUrl(`/api/imslp/work?title=${encodeURIComponent(pageTitle)}`));
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Could not load IMSLP files');
  }
  return (data.files ?? []) as ImslpFileItem[];
}

export async function downloadImslpPdf(fileName: string): Promise<Uint8Array> {
  const res = await fetch(apiUrl(`/api/imslp/download?file=${encodeURIComponent(fileName)}`));
  if (!res.ok) {
    let msg = 'Could not download PDF from IMSLP';
    try {
      const err = await res.json();
      if (err.error) msg = err.error;
    } catch {
      // Ignore JSON parse errors
    }
    throw new Error(msg);
  }
  return new Uint8Array(await res.arrayBuffer());
}
