import { NAMED_QUERIES, type NamedQuery } from './metrics-map.js';

/** Instant query against a Prometheus HTTP API. Returns null when unreachable or empty. */
export async function instantQuery(
  baseUrl: string | null,
  name: NamedQuery,
  fetchImpl: typeof fetch = fetch,
): Promise<number | null> {
  if (!baseUrl) return null;
  try {
    const url = new URL('/api/v1/query', baseUrl);
    url.searchParams.set('query', NAMED_QUERIES[name]);
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      status?: string;
      data?: { result?: Array<{ value?: [number, string] }> };
    };
    const raw = body.status === 'success' ? body.data?.result?.[0]?.value?.[1] : undefined;
    const n = raw === undefined ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
