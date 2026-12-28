import { DEFAULT_PREFERENCES, preferencesSchema, type Preferences } from '@colophon/contracts';

/**
 * How the page looks before anyone's account has loaded. The account holds the real setting;
 * this cookie is a copy so the server can draw the first page in the right theme, with no
 * flash. It says nothing about the reader and nothing trusts it.
 */
export const LOOK_COOKIE = 'colophon_look';
const YEAR = 60 * 60 * 24 * 365;

const ORDER = ['theme', 'density', 'textSize', 'lineWidth', 'articleFont'] as const;

export function encodeLook(preferences: Preferences): string {
  return ORDER.map((key) => preferences[key]).join('.');
}

export function decodeLook(value: string | undefined): Preferences {
  if (!value) return DEFAULT_PREFERENCES;
  const parts = value.split('.');
  // Unknown words fall back to the default one by one.
  return preferencesSchema.parse(Object.fromEntries(ORDER.map((key, i) => [key, parts[i]])));
}

/** The attributes tokens.css reads. "system" sets no theme, so the device decides. */
export function lookAttributes(p: Preferences) {
  return {
    'data-theme': p.theme === 'system' ? undefined : p.theme,
    'data-density': p.density,
    'data-text': p.textSize,
    'data-width': p.lineWidth,
    'data-article': p.articleFont,
  };
}

/** Applies a look to this page now and remembers it for the next one. */
export function applyLook(preferences: Preferences) {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(lookAttributes(preferences))) {
    if (value === undefined) root.removeAttribute(name);
    else root.setAttribute(name, value);
  }
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${LOOK_COOKIE}=${encodeLook(preferences)}; Path=/; Max-Age=${String(YEAR)}; SameSite=Lax${secure}`;
}
