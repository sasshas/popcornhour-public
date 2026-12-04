/**
 * Reads Wikipedia's lists of streaming services' original films into one index, for the "Netflix Original" label
 * (originals.server.ts): Netflix, Apple TV, Prime Video, Disney+ (with Star), HBO Max, Paramount+, Peacock, Hulu,
 * MGM+ and Starz. (The services were chosen with the user on 3 December 2026: ask before adding more.)
 *
 * Each list is a set of tables, one row per film. The title column (usually the first) names the film, nearly always
 * as a link to its article. The links are turned into Wikidata items (which TMDB also records for each film), so a
 * film is matched exactly even when several share a title. A row with no article (about a quarter of Netflix's) is
 * kept by title and year instead.
 *
 * No database here: this file only fetches and parses, so it can be tried on its own.
 */

import { normTitle } from "./title-match.server.ts";
import { wikiContact, wikiHeaders } from "./wiki-agent.server.ts";

export type OriginalKey =
  | "netflix" | "apple" | "prime" | "disney" | "hbo" | "paramount" | "peacock" | "hulu" | "mgm" | "starz";

export const ORIGINAL_KEYS: OriginalKey[] = [
  "netflix", "apple", "prime", "disney", "hbo", "paramount", "peacock", "hulu", "mgm", "starz",
];

/**
 * One list page. `filmsOnly`: a page of all the service's programmes, of which only the sections about films are read
 * (a heading with "film" in it).
 */
type PageSpec = string | { title: string; filmsOnly?: boolean };

/**
 * The list pages of each service. `prefix` pages are found by name, so next year's Netflix page is picked up too.
 * Read in this order, and a film on two lists keeps the first: Hulu comes before Disney+, as Disney released many
 * Hulu originals under its Star banner outside the US (the labels go by the US, as the user chose).
 */
export const WIKI_LISTS: Record<OriginalKey, { pages?: PageSpec[]; prefix?: string }> = {
  hulu: { pages: ["List of Hulu original films"] },
  netflix: { prefix: "List of Netflix original films (" },
  apple: { pages: ["List of Apple TV original films"] },
  prime: { pages: ["List of Amazon Prime Video original films"] },
  // Star was Disney+'s section for general films outside the US (Australia included).
  disney: { pages: ["List of Disney+ original films", "List of Star (Disney+) original films"] },
  hbo: { pages: ["List of HBO Max original films"] },
  paramount: { pages: ["List of Paramount+ original films"] },
  peacock: { pages: ["List of Peacock original films"] },
  mgm: { pages: [{ title: "List of MGM+ original programming", filmsOnly: true }] },
  starz: { pages: [{ title: "List of Starz original programming", filmsOnly: true }] },
};

/**
 * Sections that are not the service's own films: cinema releases it only streams early for a fee (Disney's Premier
 * Access), films it only distributes (Hulu's co-distributed films, ones it streams only outside the US) and plans.
 * The closing sections have no film tables anyway.
 */
const SKIP_SECTION =
  /premier access|international distribution|co-distributed|in development|see also|notes|references|external links/i;

export type WikiRow = {
  section: string;
  article: string | null;
  title: string | null;
  year: string | null;
  /** The release (streaming) date in the row: "2026-12-10", or a month's last day when only the month is known. */
  date: string | null;
  /** False when only the month is known (the date is then that month's last day). */
  exact: boolean;
  /** The title as the list shows it (link text, footnotes removed), for the Originals page. */
  label: string | null;
  /** The release cell as words when it is not a day or month ("2027", "Late 2026", "TBA"), else null. */
  when: string | null;
  /** In a section for films still to come ("Upcoming", "Awaiting release"). */
  listedUpcoming: boolean;
};

/**
 * One film on a list, for the Originals page: every row, dated or not. Whether it is still to come is decided when
 * the page asks (a date passes), from `date`, else `listedUpcoming` and `year`.
 */
export type WikiFilm = {
  service: OriginalKey;
  item: string | null;
  title: string;
  /** The Wikipedia article, for the films TMDB does not have yet. */
  article: string | null;
  date: string | null;
  exact: boolean;
  when: string | null;
  year: string | null;
  listedUpcoming: boolean;
};

/** A film on a list with a release date (or month) from about a month ago on: for the Calendar. */
export type WikiUpcoming = {
  service: OriginalKey;
  /** Its Wikidata item, when the row links to an article. */
  item: string | null;
  title: string;
  date: string;
  exact: boolean;
};

export type WikiIndex = {
  /** Wikidata item -> service, e.g. "Q12345": "netflix". */
  byItem: Record<string, OriginalKey>;
  /** "<normalised title>|<year>" -> service, for rows with no article. */
  byTitle: Record<string, OriginalKey>;
  /** Films found on each service's lists. */
  counts: Record<OriginalKey, number>;
  /** Films with a release date (or month) from about a month ago on (missing in an index built before 3 Dec 2026). */
  upcoming?: WikiUpcoming[];
  /** Every film on the lists, once per service (missing in an index built before 4 Dec 2026). */
  films?: WikiFilm[];
};

const API = "https://en.wikipedia.org/w/api.php";
/**
 * Gap between requests. Wikipedia allows a client that gives no contact details 10 requests a minute, and one that
 * does (WIKI_CONTACT, see wiki-agent.server.ts) 200 (mediawiki.org/wiki/Wikimedia_APIs/Rate_limits). Both keep well
 * under the limit, leaving room for the app's other Wikipedia lookups (plots, people, episodes). A whole read is about
 * 40 requests: some 6 minutes without a contact, under a minute with one, once a week.
 */
const gapMs = () => (wikiContact() ? 1200 : 9000);
/** Wait after "slow down" when Wikipedia does not say how long (it usually sends Retry-After). */
const RETRY_WAIT_MS = 60_000;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;

/** One API call, spaced from the last, retried (after a pause) when Wikipedia says to slow down. */
async function api<T>(params: Record<string, string>): Promise<T> {
  const url = `${API}?${new URLSearchParams({ format: "json", formatversion: "2", maxlag: "5", ...params })}`;
  for (let attempt = 0; ; attempt++) {
    const gap = lastCall + gapMs() - Date.now();
    if (gap > 0) await wait(gap);
    lastCall = Date.now();
    const res = await fetch(url, { headers: wikiHeaders(), signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    let body: (T & { error?: { code?: string; info?: string } }) | null = null;
    try {
      body = JSON.parse(text);
    } catch {
      // "You are making too many requests" comes back as plain text
    }
    const slowDown = res.status === 429 || res.status === 503 || !body || body.error?.code === "maxlag";
    if (slowDown && attempt < 4) {
      const asked = Number(res.headers.get("retry-after")) * 1000;
      await wait(Math.min(Math.max(asked || 0, RETRY_WAIT_MS * (attempt + 1)), 10 * 60_000));
      continue;
    }
    if (!res.ok || !body) throw new Error(`Wikipedia answered ${res.status}`);
    if (body.error) throw new Error(`Wikipedia: ${body.error.code ?? "error"}`);
    return body;
  }
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_RE = "(January|February|March|April|May|June|July|August|September|October|November|December)";
const pad2 = (n: number) => String(n).padStart(2, "0");
const monthNo = (name: string) => MONTHS.indexOf(name.toLowerCase()) + 1;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * The first date in a table cell: "December 10, 2026", "10 December 2026", {{dts|December 10, 2026}} or
 * {{dts|2026|12|10}} give that day; "December 2026" gives the month's last day (exact false). A year alone, "Late 2026"
 * or "TBA" give nothing. Hidden sort dates ({{dts|...|format=hide}}, written before "Late 2026") are ignored, as are
 * footnotes and references.
 */
export function parseWikiDate(cell: string): { date: string; exact: boolean } | null {
  let t = cell
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<ref[^>]*\/>/gi, " ")
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, " ")
    .replace(/\{\{(?:dts|sort|date)[^{}]*format\s*=\s*hide[^{}]*\}\}/gi, " ")
    .replace(/\{\{(?:efn|efn-lr|refn|sfn|cn|citation needed)[^{}]*\}\}/gi, " ");
  // {{dts|2026|12|10}}, {{start date|2026|12|10}}, {{film date|2026|12|10}}
  const parts = /\{\{\s*(?:dts|start date|film date)\s*\|\s*(\d{4})\s*\|\s*(\d{1,2})\s*\|\s*(\d{1,2})/i.exec(t);
  if (parts) return { date: `${parts[1]}-${pad2(+parts[2])}-${pad2(+parts[3])}`, exact: true };
  t = t.replace(/\{\{\s*(?:dts|start date|film date)\s*\|([^{}|]*)[^{}]*\}\}/gi, " $1 ");
  let m = new RegExp(`${MONTH_RE}\\s+(\\d{1,2}),?\\s+(\\d{4})`, "i").exec(t);
  if (m) return { date: `${m[3]}-${pad2(monthNo(m[1]))}-${pad2(+m[2])}`, exact: true };
  m = new RegExp(`(\\d{1,2})\\s+${MONTH_RE}\\s+(\\d{4})`, "i").exec(t);
  if (m) return { date: `${m[3]}-${pad2(monthNo(m[2]))}-${pad2(+m[1])}`, exact: true };
  m = new RegExp(`${MONTH_RE}\\s+(\\d{4})`, "i").exec(t);
  if (m) {
    const y = +m[2];
    const mo = monthNo(m[1]);
    return { date: `${y}-${pad2(mo)}-${pad2(lastDay(y, mo))}`, exact: false };
  }
  return null;
}

/**
 * A cell as plain words: footnotes, references and comments removed, links as their text, {{sort|key|Text}} as its
 * text, a hidden sort date dropped. "''[[Bad Day (2026 film)|Bad Day]]''<ref>…</ref>" -> "Bad Day".
 */
export function cellWords(cell: string): string {
  return cell
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<ref[^>]*\/>/gi, " ")
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, " ")
    .replace(/\{\{(?:dts|sort|date)[^{}]*format\s*=\s*hide[^{}]*\}\}/gi, " ")
    .replace(/\{\{(?:efn|efn-lr|refn|sfn|cn|citation needed|abbr)[^{}]*\}\}/gi, " ")
    .replace(/\{\{\s*(?:sort|sortname)\s*\|[^{}|]*\|([^{}]*)\}\}/gi, "$1")
    .replace(/\{\{\s*(?:TBA|tba)\s*\}\}/g, "TBA")
    .replace(/\{\{\s*n\/?a\s*\}\}/gi, " ")
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/\{\{[^{}]*\}\}/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/'{2,}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Splits `s` on `sep` where it is not inside [[...]] or {{...}}. */
function splitTop(s: string, sep: RegExp): string[] {
  const out: string[] = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    if (two === "[[" || two === "{{") {
      depth++;
      i++;
    } else if ((two === "]]" || two === "}}") && depth > 0) {
      depth--;
      i++;
    } else if (depth === 0 && sep.test(two)) {
      out.push(s.slice(last, i));
      last = i + 2;
      i++;
    }
  }
  out.push(s.slice(last));
  return out;
}

type Cell = { head: boolean; attrs: string; text: string };

/** The cells on one table line ("| a || b", "! scope=row | Title"): each with its attributes and its text. */
function cellsOfLine(line: string): Cell[] {
  const head = line.startsWith("!");
  return splitTop(line.slice(1), /^(\|\||!!)$/).map((raw) => {
    // "rowspan="2" | November 12, 2019": the attributes are what comes before the first "|" outside links/templates.
    const i = firstBar(raw);
    if (i >= 0) {
      const attrs = raw.slice(0, i);
      if (/=/.test(attrs) && !/\[\[|\{\{/.test(attrs)) return { head, attrs, text: raw.slice(i + 1).trim() };
    }
    return { head, attrs: "", text: raw.trim() };
  });
}

/** Where the first "|" outside [[...]] and {{...}} is, or -1. */
function firstBar(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    if (two === "[[" || two === "{{") {
      depth++;
      i++;
    } else if ((two === "]]" || two === "}}") && depth > 0) {
      depth--;
      i++;
    } else if (depth === 0 && s[i] === "|") return i;
  }
  return -1;
}

/** The film rows of one list page's wikitext. */
export function parseRows(wikitext: string): WikiRow[] {
  type Raw = { section: string; path: string[]; lines: string[]; table: number };
  const raws: Raw[] = [];
  // The headings above the current line, by level (== is 2): "Original films > Feature films".
  let path: string[] = [];
  let section = "";
  let depth = 0;
  let table = 0;
  let row: Raw | null = null;
  const flush = () => {
    if (row && row.lines.length) raws.push(row);
    row = null;
  };
  for (const rawLine of wikitext.split("\n")) {
    const line = rawLine.trim();
    const heading = /^(={2,})\s*(.+?)\s*\1$/.exec(line);
    if (heading && depth === 0) {
      const level = heading[1].length;
      path = [...path.slice(0, Math.max(0, level - 2)), heading[2]];
      section = path.join(" > ");
      continue;
    }
    if (line.startsWith("{|")) {
      depth++;
      if (depth === 1) table++;
      continue;
    }
    if (line.startsWith("|}")) {
      flush();
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 1) continue; // outside a table, or inside a table within a cell
    if (line.startsWith("|-")) {
      flush();
      row = { section, path, lines: [], table };
      continue;
    }
    if (line.startsWith("|+")) continue; // caption
    row ??= { section, path, lines: [], table };
    if (line.startsWith("|") || line.startsWith("!")) row.lines.push(line);
    else if (row.lines.length) row.lines[row.lines.length - 1] += ` ${line}`;
  }
  flush();

  const out: WikiRow[] = [];
  // Per table: its column headings, and cells spanning down into the next rows (rowspan), by column.
  let tableNo = -1;
  let headers: string[] | null = null;
  let carry = new Map<number, { text: string; left: number }>();
  for (const r of raws) {
    if (r.table !== tableNo) {
      tableNo = r.table;
      headers = null;
      carry = new Map();
    }
    const first = r.lines[0];
    const cells = r.lines.flatMap(cellsOfLine);
    // Column headings ("! Title"), but not a title written as a row heading (`! scope="row" | ''[[Film]]''`).
    if (first.startsWith("!") && !/scope\s*=\s*"?row/i.test(first)) {
      // The first heading row names the columns; a later one spanning the table ("Awaiting release") does not.
      if (!headers && !(cells.length === 1 && /colspan/i.test(cells[0].attrs))) {
        headers = cells.map((c) => c.text.replace(/<[^>]*>|\{\{[^}]*\}\}|\[\[|\]\]|'/g, "").trim().toLowerCase());
      }
      continue;
    }
    // Lay the cells out by column, putting in those carried down from rows above.
    const cols: string[] = [];
    let own = 0;
    for (let col = 0; own < cells.length || carry.has(col); col++) {
      const c = carry.get(col);
      if (c) {
        cols.push(c.text);
        if (--c.left <= 0) carry.delete(col);
        continue;
      }
      const cell = cells[own++];
      cols.push(cell.text);
      const span = Number(/rowspan\s*=\s*"?(\d+)/i.exec(cell.attrs)?.[1] ?? 1);
      if (span > 1) carry.set(col, { text: cell.text, left: span - 1 });
    }
    if (r.path.some((h) => SKIP_SECTION.test(h))) continue;

    // The title: the column headed "Title" (or "Film"), else the first.
    const named = headers?.findIndex((h) => /^(title|film|films)$/.test(h) || /\btitle\b/.test(h)) ?? -1;
    const titleCol = named >= 0 ? named : 0;
    const cell = cols[titleCol] ?? "";
    const link = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/.exec(cell);
    const italic = /''\s*(?:\[\[(?:[^\]|]*\|)?)?([^'[\]|{}]+)/.exec(cell);
    const others = cols.filter((_, i) => i !== titleCol);
    // Read from the cells' words, so a year in a reference ("accessed 2025") does not count.
    const year = /\b(19[5-9]\d|20[0-4]\d)\b/.exec(others.map(cellWords).join(" "))?.[1] ?? null;
    const article = link ? link[1].trim().replace(/_/g, " ") : null;
    // A link to something that is not an article about the film (a file, a category).
    if (article && /^(file|image|category):/i.test(article)) continue;
    const title = (italic?.[1] ?? article ?? "").trim() || null;
    if (!article && !title) continue;

    // The streaming date: the column named for the release or premiere (not a cinema release), else none. A column
    // named "Year" (Apple's coming films) gives words only.
    const dateCol = headers?.findIndex((h) => /release|premiere|date/.test(h) && !/theatrical|cinema/.test(h)) ?? -1;
    const wordsCol = dateCol >= 0 ? dateCol : (headers?.findIndex((h) => /^year$/.test(h)) ?? -1);
    const when = dateCol >= 0 && dateCol !== titleCol && cols[dateCol] ? parseWikiDate(cols[dateCol]) : null;
    const words = !when && wordsCol >= 0 && wordsCol !== titleCol ? cellWords(cols[wordsCol] ?? "") : null;
    out.push({
      section: r.section,
      article,
      title,
      year: year ?? /\b(20[0-4]\d)\b/.exec(words ?? "")?.[1] ?? null,
      date: when?.date ?? null,
      exact: when?.exact ?? false,
      label: cellWords(cell) || title,
      when: words || null,
      listedUpcoming: r.path.some((h) => /upcoming|awaiting|undated/i.test(h)),
    });
  }
  return out;
}

/** The pages of a service's lists, by name or by name prefix (redirects left out). */
async function pagesOf(key: OriginalKey): Promise<Exclude<PageSpec, string>[]> {
  const spec = WIKI_LISTS[key];
  const out = (spec.pages ?? []).map((p) => (typeof p === "string" ? { title: p } : p));
  if (spec.prefix) {
    const r = await api<{ query?: { allpages?: { title: string }[] } }>({
      action: "query",
      list: "allpages",
      apprefix: spec.prefix,
      apfilterredir: "nonredirects",
      aplimit: "50",
    });
    out.unshift(...(r.query?.allpages ?? []).map((p) => ({ title: p.title })));
  }
  return out;
}

async function rowsOf(page: string): Promise<WikiRow[]> {
  const r = await api<{ parse?: { wikitext?: string } }>({ action: "parse", page, prop: "wikitext", redirects: "1" });
  return parseRows(r.parse?.wikitext ?? "");
}

/** Wikipedia's spelling of a link target: first letter capital, underscores as spaces. */
const linkTitle = (s: string) => {
  const t = s.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/**
 * The Wikidata item of every article a list page links to, by the link's own spelling (redirects followed). Read
 * through the page's links (500 per request) rather than article by article, so a whole page costs a request or two.
 */
async function linkedItems(page: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const redirects = new Map<string, string>();
  let cont: Record<string, string> = {};
  for (let i = 0; i < 20; i++) {
    const r = await api<{
      continue?: Record<string, string>;
      query?: {
        redirects?: { from: string; to: string }[];
        pages?: { title: string; pageprops?: { wikibase_item?: string } }[];
      };
    }>({
      action: "query",
      generator: "links",
      titles: page,
      gplnamespace: "0",
      gpllimit: "max",
      prop: "pageprops",
      ppprop: "wikibase_item",
      redirects: "1",
      ...cont,
    });
    for (const p of r.query?.pages ?? []) if (p.pageprops?.wikibase_item) out.set(p.title, p.pageprops.wikibase_item);
    for (const d of r.query?.redirects ?? []) redirects.set(d.from, d.to);
    if (!r.continue) break;
    cont = r.continue;
  }
  for (const [from, to] of redirects) {
    const qid = out.get(to);
    if (qid) out.set(from, qid);
  }
  return out;
}

export const titleKey = (title: string, year: string | number) => `${normTitle(title)}|${year}`;

/**
 * Reads every list into one index. Takes a few minutes (requests are spaced out). A service whose list could not be
 * read is left out of the index rather than failing the rest; `failed` names it.
 */
export async function buildWikiIndex(
  onProgress?: (msg: string) => void,
): Promise<{ index: WikiIndex; failed: OriginalKey[] }> {
  const index: WikiIndex = {
    byItem: {},
    byTitle: {},
    counts: Object.fromEntries(ORIGINAL_KEYS.map((k) => [k, 0])) as Record<OriginalKey, number>,
    upcoming: [],
    films: [],
  };
  const failed: OriginalKey[] = [];
  // Dated films from about a month back are kept for the Calendar (this month's earlier days included).
  const since = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  for (const key of Object.keys(WIKI_LISTS) as OriginalKey[]) {
    try {
      const rows: WikiRow[] = [];
      const items = new Map<string, string>();
      for (const page of await pagesOf(key)) {
        rows.push(
          ...(await rowsOf(page.title)).filter(
            (r) => !page.filmsOnly || /film/i.test(r.section),
          ),
        );
        for (const [title, qid] of await linkedItems(page.title)) items.set(title, qid);
      }
      let n = 0;
      // Each film once on this service's page (a film can be in two tables, or on two year pages).
      const seen = new Set<string>();
      for (const r of rows) {
        const qid = r.article ? items.get(linkTitle(r.article)) : undefined;
        const shown = r.label || r.title;
        const once = qid ?? `${normTitle(shown ?? "")}|${r.date ?? r.year ?? ""}`;
        if (shown && !seen.has(once)) {
          seen.add(once);
          index.films!.push({
            service: key,
            item: qid ?? null,
            title: shown,
            article: qid && r.article ? linkTitle(r.article) : null,
            date: r.date,
            exact: r.exact,
            when: r.when,
            year: r.year,
            listedUpcoming: r.listedUpcoming,
          });
        }
        if (r.date && r.date >= since && r.title) {
          index.upcoming!.push({ service: key, item: qid ?? null, title: r.title, date: r.date, exact: r.exact });
        }
        if (qid) {
          index.byItem[qid] ??= key;
          n++;
        } else if (r.title && r.year) {
          index.byTitle[titleKey(r.title, r.year)] ??= key;
          n++;
        }
      }
      index.counts[key] = n;
      const linked = rows.filter((r) => r.article && items.has(linkTitle(r.article))).length;
      const dated = index.upcoming!.filter((u) => u.service === key).length;
      onProgress?.(`${key}: ${rows.length} rows, ${linked} by article, ${n} films, ${dated} dated from ${since}`);
    } catch (e) {
      failed.push(key);
      onProgress?.(`${key}: failed (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return { index, failed };
}
