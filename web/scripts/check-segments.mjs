import assert from 'node:assert/strict';
import { reportSegments, sentenceExcerpt } from '../src/report-segments.ts';
const text = '😀中文 12 and 12 <script>unsafe</script>';
const first = text.indexOf('12'),
  last = text.lastIndexOf('12');
const claims = [
  { claim_id: 'first', literal: '12', location: { start: first, end: first + 2 } },
  { claim_id: 'last', literal: '12', location: { start: last, end: last + 2 } },
];
const parts = reportSegments(text, claims);
assert.equal(parts.map((p) => p.text).join(''), text);
assert.deepEqual(
  parts.filter((p) => p.claims.length).map((p) => p.claims[0].claim_id),
  ['first', 'last'],
);
assert.throws(() => reportSegments(text, [{ claim_id: 'bad', literal: text.slice(1, 2), location: { start: 1, end: 2 } }]));
assert.throws(() => reportSegments(text, [{ ...claims[0], literal: 'wrong' }]));
const overlap = reportSegments(text, [...claims, { ...claims[0], claim_id: 'also-first' }]);
assert.equal(overlap.map((p) => p.text).join(''), text);
assert.equal(overlap.find((p) => p.claims.length === 2).text, '12');
console.log('UTF-16, repeated literal, overlap and invalid-boundary checks passed.');

const narrative = '😀 First sentence has 10. Middle sentence has 20 and 30. Last sentence has 40.';
function at(literal) {
  const start = narrative.indexOf(literal);
  return { claim_id: literal, literal, location: { start, end: start + literal.length } };
}
for (const number of ['10', '20', '30', '40']) {
  const part = sentenceExcerpt(narrative, at(number));
  assert.equal(part.before + part.target + part.after, narrative.slice(part.start, part.end));
  assert.equal(part.target, number);
  assert.ok(part.start === 0 || /\s/.test(narrative[part.start - 1]));
  assert.ok(part.end === narrative.length || /\s/.test(narrative[part.end - 1]));
}
assert.equal(sentenceExcerpt(narrative, at('10')).start, 0);
assert.equal(sentenceExcerpt(narrative, at('40')).end, narrative.length);
assert.deepEqual(
  [sentenceExcerpt(narrative, at('20')).start, sentenceExcerpt(narrative, at('20')).end],
  [sentenceExcerpt(narrative, at('30')).start, sentenceExcerpt(narrative, at('30')).end],
);
assert.equal(
  sentenceExcerpt(narrative, at('20')).before + sentenceExcerpt(narrative, at('20')).target + sentenceExcerpt(narrative, at('20')).after,
  narrative,
);
const only = 'Only 12 and 12.';
const second = { claim_id: 'second', literal: '12', location: { start: only.lastIndexOf('12'), end: only.lastIndexOf('12') + 2 } };
assert.equal(sentenceExcerpt(only, second).before, 'Only 12 and ');
console.log('Sentence boundaries, first/last targets, same-sentence targets and UTF-16 excerpt checks passed.');
