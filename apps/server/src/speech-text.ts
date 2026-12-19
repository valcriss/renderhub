// What a speech engine reads: French amounts, signs and dates written the way they
// are said, then cut in segments. Pure: no database, no local import.

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export const SEGMENT_CHARS = 300;

const date = (whole: string, day: string, month: string, year: string) => {
  const [d, m] = [Number(day), Number(month)];
  if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(Number(year), m, 0)).getUTCDate()) return whole;
  return `${d === 1 ? '1er' : d} ${MONTHS[m - 1]} ${year}`;
};

const euros = (whole: string, cents: string | undefined) => {
  const [units, rest] = [Number(whole), Number((cents ?? '').padEnd(2, '0'))];
  const amount = `${whole} euro${units >= 2 ? 's' : ''}`;
  if (rest === 0) return amount;
  const change = `${rest} centime${rest >= 2 ? 's' : ''}`;
  if (units === 0) return change;
  return rest < 10 ? `${amount} et ${change}` : `${amount} ${rest}`;
};

/** Rewrites what engines misread (docs/69-sp-07-kokoro.md), without changing the meaning. */
export function normalizeFrench(text: string): string {
  return text
    // The thousands of French typography are separated by (non-breaking) spaces.
    .replace(/(?<![\d,.])\d{1,3}(?:[ \u00a0\u2009\u202f]\d{3})+(?!\d)/g, (number) => number.replace(/\D/g, ''))
    .replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/])/g, date)
    // A sign, not a hyphen or a range.
    .replace(/(^|[\s(:«])[-\u2212](?=\d)/g, '$1moins ')
    .replace(/(?<![\d,.])(\d+)(?:[,.](\d{1,2}))?[ \u00a0\u202f]?(?:€|EUR\b)/g, (_all, units: string, cents?: string) => euros(units, cents))
    .replace(/[ \u00a0\u202f]?%/g, ' pour cent')
    .replace(/[\u00a0\u2009\u202f]/g, ' ');
}

/** Groups whole sentences up to the size; a longer sentence is cut at a comma or a space. */
export function segment(text: string, size = SEGMENT_CHARS): string[] {
  const pieces = text.split(/(?<=[.!?…])\s+|\n+/).map((piece) => piece.trim()).filter(Boolean).flatMap((sentence) => {
    const parts: string[] = [];
    let rest = sentence;
    while (rest.length > size) {
      const window = rest.slice(0, size + 1);
      const comma = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(': '));
      const space = window.lastIndexOf(' ');
      const cut = comma > 0 ? comma + 1 : space > 0 ? space : size;
      parts.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    return rest ? [...parts, rest] : parts;
  });
  return pieces.reduce<string[]>((segments, piece) => {
    const last = segments.at(-1);
    if (last !== undefined && last.length + 1 + piece.length <= size) segments[segments.length - 1] = `${last} ${piece}`;
    else segments.push(piece);
    return segments;
  }, []);
}
