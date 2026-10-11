import bidiFactory from "bidi-js";
import { normalizeSubjectPattern } from "./runtime.js";

const bidi = bidiFactory();

// The dependency patch uses code-point indexing and Unicode 17 character classes.
/** Matching/search text only; retain the original subject for display and delivery. */
export function subjectSearchText(subject: string): string {
  const variants = [normalizeSubjectPattern(subject)];
  // Email clients differ in base direction; check both without guessing line wrapping.
  // Reorder before removing controls, which carry the display-order instructions.
  for (const direction of ["ltr", "rtl"] as const) {
    const levels = bidi.getEmbeddingLevels(subject, direction);
    variants.push(normalizeSubjectPattern(bidi.getReorderedString(subject, levels)));
  }
  return [...new Set(variants)].join("\n");
}
