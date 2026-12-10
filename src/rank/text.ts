/**
 * Text preparation, the same for every method (VALIDATION_PLAN.md, change of 2026-12-09):
 * title, a blank line, then the body, with issue references and links removed so that a
 * duplicate that mentions its original's number gives nothing away.
 */

const URL = /\b(?:https?:\/\/|www\.)\S+/gi;
// owner/repo#123, GH-123 and #123; the character before # must not be a word character, so
// colour codes and anchors inside words are kept
const ISSUE_REF = /\b[\w.-]+\/[\w.-]+#\d+\b|(?<![\w&])#\d+\b|\bGH-\d+\b/gi;

export function stripRefs(text: string): string {
  return text.replace(URL, " ").replace(ISSUE_REF, " ");
}

export function prepare(title: string, body: string): string {
  return `${stripRefs(title).trim()}\n\n${stripRefs(body).trim()}`;
}

/** A short list of very common English words; everything else is kept, including numbers. */
const STOP = new Set(
  ("a an and are as at be but by can do does for from has have i if in into is it its me my no not of on or " +
    "so than that the their then there these this to was we were what when which while will with you your").split(" "),
);

/** Lowercased letter-or-digit runs of 2+ characters, without stop words. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const t of text.toLowerCase().split(/[^\p{L}\p{N}_]+/u)) {
    if (t.length >= 2 && !STOP.has(t)) out.push(t);
  }
  return out;
}
