import { getDomain } from "tldts";

/** Synchronous, tldts-backed site key extraction. Kept out of the root entry so
 * tldts's public-suffix table never enters bundles that only import types or
 * validators from @maskly/shared. */
export function siteKeyFromUrlSync(url: string): string {
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return getDomain(hostname) ?? hostname;
  } catch {
    return "";
  }
}
