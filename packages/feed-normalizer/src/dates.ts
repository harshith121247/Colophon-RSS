/**
 * Lenient date parsing for the dates feeds actually contain: RFC 822/1123 in all its
 * variants (two-digit years, missing seconds, named or numeric zones, localized day
 * names), ISO 8601 with or without a zone, and a few common junk forms. Returns null when
 * nothing sensible can be read; never throws.
 */

const MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  sept: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/** Zone abbreviations seen in real feeds, as minutes east of UTC. */
const ZONES: Record<string, number> = {
  UT: 0,
  UTC: 0,
  GMT: 0,
  Z: 0,
  EST: -300,
  EDT: -240,
  CST: -360,
  CDT: -300,
  MST: -420,
  MDT: -360,
  PST: -480,
  PDT: -420,
  AKST: -540,
  AKDT: -480,
  HST: -600,
  BST: 60,
  IST: 330,
  CET: 60,
  CEST: 120,
  EET: 120,
  EEST: 180,
  WET: 0,
  WEST: 60,
  MSK: 180,
  JST: 540,
  KST: 540,
  AEST: 600,
  AEDT: 660,
  NZST: 720,
  NZDT: 780,
};

function zoneOffsetMinutes(zone: string | undefined): number | null {
  if (!zone) return 0; // no zone given: treat as UTC
  const z = zone.trim().toUpperCase();
  if (z in ZONES) return ZONES[z] ?? 0;
  const numeric = /^(?:GMT|UTC)?([+-])(\d{1,2}):?(\d{2})?$/.exec(z);
  if (numeric) {
    const sign = numeric[1] === '-' ? -1 : 1;
    return sign * (Number(numeric[2]) * 60 + Number(numeric[3] ?? 0));
  }
  return null;
}

function build(
  year: number,
  month: number,
  day: number,
  h: number,
  m: number,
  s: number,
  offset: number,
): Date | null {
  if (year < 100) year += year < 50 ? 2000 : 1900;
  if (month < 0 || month > 11 || day < 1 || day > 31 || h > 24 || m > 59 || s > 60) return null;
  const ms = Date.UTC(year, month, day, h, m, Math.min(s, 59)) - offset * 60_000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

const ZONE = '((?:GMT|UTC)?[+-]\\d{1,2}(?::?\\d{2})?|[A-Za-z]{1,5})';
const RFC822 = new RegExp(
  '^(?:[^\\d,\\s]+,?\\s*)?(\\d{1,2})[\\s-]+([A-Za-z]{3,9})\\.?[\\s-]+(\\d{2,4})' +
    '(?:[\\sT,]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?(?:\\.\\d+)?)?\\s*' +
    ZONE +
    '?\\s*$',
);
const ISO =
  /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:[.,]\d+)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
const ISO_COMPACT =
  /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
const MONTH_FIRST = new RegExp(
  // A leading day name must end in a comma ("Tue, Jan 5"), or it would eat the month.
  '^(?:[^\\d,\\s]+,\\s*)?([A-Za-z]{3,9})\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})' +
    '(?:[\\s,]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?\\s*(AM|PM)?)?\\s*' +
    ZONE +
    '?\\s*$',
  'i',
);

export function parseFeedDate(raw: string | null | undefined): Date | null {
  const value = raw?.trim().replace(/\s+/g, ' ');
  if (!value || value.length > 100) return null;

  const iso = ISO.exec(value) ?? ISO_COMPACT.exec(value);
  if (iso) {
    const offset = iso[7] ? zoneOffsetMinutes(iso[7].replace(/^([+-]\d{2})$/, '$1:00')) : 0;
    if (offset === null) return null;
    return build(
      Number(iso[1]),
      Number(iso[2]) - 1,
      Number(iso[3]),
      Number(iso[4] ?? 0),
      Number(iso[5] ?? 0),
      Number(iso[6] ?? 0),
      offset,
    );
  }

  const rfc = RFC822.exec(value);
  if (rfc) {
    const month = MONTHS[(rfc[2] ?? '').slice(0, 3).toLowerCase()];
    const offset = zoneOffsetMinutes(rfc[7]);
    if (month !== undefined && offset !== null) {
      return build(
        Number(rfc[3]),
        month,
        Number(rfc[1]),
        Number(rfc[4] ?? 0),
        Number(rfc[5] ?? 0),
        Number(rfc[6] ?? 0),
        offset,
      );
    }
  }

  const mf = MONTH_FIRST.exec(value);
  if (mf) {
    const month = MONTHS[(mf[1] ?? '').slice(0, 3).toLowerCase()];
    // "PM" can be read as the zone when the AM/PM slot is empty; fold it back.
    let meridiem = mf[7]?.toUpperCase();
    let zone = mf[8];
    if (!meridiem && (zone?.toUpperCase() === 'AM' || zone?.toUpperCase() === 'PM')) {
      meridiem = zone.toUpperCase();
      zone = undefined;
    }
    const offset = zoneOffsetMinutes(zone);
    let hour = Number(mf[4] ?? 0);
    if (meridiem === 'PM' && hour < 12) hour += 12;
    if (meridiem === 'AM' && hour === 12) hour = 0;
    if (month !== undefined && offset !== null) {
      return build(
        Number(mf[3]),
        month,
        Number(mf[2]),
        hour,
        Number(mf[5] ?? 0),
        Number(mf[6] ?? 0),
        offset,
      );
    }
  }

  // Unix timestamps occasionally appear in JSON-ish feeds.
  if (/^\d{9,10}$/.test(value)) return new Date(Number(value) * 1000);
  return null;
}
