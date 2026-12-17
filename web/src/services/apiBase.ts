const RAW_BASE = ((import.meta.env.VITE_API_BASE as string | undefined) ?? '').trim();

export const API_BASE = RAW_BASE.replace(/\/+$/, '');

export function apiUrl(path: string): string {
  const clean = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${clean}`;
}

export function isRemoteEdgeBackend(): boolean {
  return API_BASE.length > 0;
}
