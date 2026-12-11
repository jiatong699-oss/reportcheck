export type LocatedClaim = { claim_id: string; literal: string; location: { start: number; end: number } };
export type Segment = { text: string; claims: LocatedClaim[] };
// JS string offsets and Python-exported locations are both UTF-16 code units.
// Reject broken boundaries; repeated literals must never be located with indexOf.
export function reportSegments(text: string, claims: LocatedClaim[]): Segment[] {
  const boundaries = new Set([0, text.length]);
  for (const c of claims) {
    const { start, end } = c.location;
    const split = (n: number) => n > 0 && n < text.length && /[\uD800-\uDBFF]/.test(text[n - 1]) && /[\uDC00-\uDFFF]/.test(text[n]);
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      end > text.length ||
      split(start) ||
      split(end) ||
      text.slice(start, end) !== c.literal
    )
      throw Error('invalid_report_location');
    boundaries.add(start);
    boundaries.add(end);
  }
  const points = [...boundaries].sort((a, b) => a - b);
  return points.slice(0, -1).map((start, i) => ({
    text: text.slice(start, points[i + 1]),
    claims: claims.filter((c) => c.location.start <= start && c.location.end >= points[i + 1]),
  }));
}

export function sentenceExcerpt(text: string, claim: LocatedClaim) {
  reportSegments(text, [claim]);
  const sentences = [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text)].filter((s) => s.segment.trim());
  const index = sentences.findIndex((s) => s.index <= claim.location.start && claim.location.end <= s.index + s.segment.length);
  if (index < 0) throw Error('target_sentence_not_found');
  const start = sentences[Math.max(0, index - 1)].index;
  const last = sentences[Math.min(sentences.length - 1, index + 1)];
  const end = last.index + last.segment.length;
  return {
    start,
    end,
    before: text.slice(start, claim.location.start),
    target: text.slice(claim.location.start, claim.location.end),
    after: text.slice(claim.location.end, end),
  };
}
