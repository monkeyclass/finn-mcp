import { FinnError } from '../http.js';

export function ok(text: string) {
  return { content: [{ type: 'text' as const, text }] };
}

export function fail(e: unknown) {
  const msg = e instanceof FinnError ? e.message : `Unexpected error: ${(e as Error)?.message ?? String(e)}`;
  return { content: [{ type: 'text' as const, text: msg }], isError: true };
}
