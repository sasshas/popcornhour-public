/**
 * How the app names itself to Wikipedia and Wikidata (plots, people, episodes, the streaming-originals lists).
 *
 * Wikimedia asks automated clients for a User-Agent with contact details, and allows one without them only 10
 * requests a minute (200 with them): mediawiki.org/wiki/Wikimedia_APIs/Rate_limits. The contact is an optional
 * setting, WIKI_CONTACT (an email address or a web link), so it lives in the server's .env and never in the code or
 * the public copy of it. Without it the app names itself generically and keeps to the lower limit.
 */

const BASE = "Popcornhour/1.0 (self-hosted movie tracker";

/** WIKI_CONTACT if it looks like an email address or a web link (one line, nothing that could break the header). */
export function wikiContact(): string | null {
  const v = process.env.WIKI_CONTACT?.trim();
  if (!v || v.length > 200 || /[\r\n()]/.test(v)) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || /^https?:\/\/\S+$/.test(v) ? v : null;
}

/** Headers for a Wikipedia or Wikidata request. */
export function wikiHeaders(): Record<string, string> {
  const contact = wikiContact();
  return { "User-Agent": contact ? `${BASE}; ${contact})` : `${BASE})`, Accept: "application/json" };
}
