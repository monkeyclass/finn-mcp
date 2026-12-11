/** Formatting helpers: Norwegian number format, dd/mm YYYY dates in Oslo time. */

const TZ = 'Europe/Oslo';

export function formatDate(d: Date | number): string {
  const date = typeof d === 'number' ? new Date(d) : d;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  return `${p('day')}/${p('month')} ${p('year')} ${p('hour')}:${p('minute')}`;
}

/** 6200 → "6 200 kr" (as FINN shows prices; a plain space between thousands). */
export function formatPrice(amount: number | undefined | null, currency = 'kr'): string {
  if (amount === undefined || amount === null || !Number.isFinite(amount)) return 'no price';
  const n = new Intl.NumberFormat('nb-NO').format(amount).replace(/[  ]/g, ' ').replace(/−/g, '-');
  return `${n} ${currency === 'NOK' ? 'kr' : currency}`;
}

/** "10.12.2026 kl. 22:32" (as FINN shows it) → "10/12 2026 22:32". */
export function finnStampToDisplay(s: string): string {
  const m = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s*kl\.\s*(\d{1,2}):(\d{2}))?/);
  if (!m) return s.trim();
  const [, d, mo, y, h, mi] = m;
  const date = `${d!.padStart(2, '0')}/${mo!.padStart(2, '0')} ${y}`;
  return h ? `${date} ${h.padStart(2, '0')}:${mi}` : date;
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}
