import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Ops, 2 Dec: post-run guards took 13-20 s on some answers with no overlap, and
 * a research that ran every level logged neither its ways in nor its spend.
 */
describe('what is slow, and what a research found, is in the log', () => {
  const chat = readFileSync(join(__dirname, '..', 'chat.service.ts'), 'utf8');
  const research = readFileSync(join(__dirname, '..', 'fullResearch.service.ts'), 'utf8');

  it('names each part of the guards stage, in order, before the remainder', () => {
    const parts = [
      "lap(postRun, 'guards-plan');",
      "lap(postRun, 'guards-names');",
      "lap(postRun, 'guards-asked');",
      "lap(postRun, 'guards-file');",
      "lap(postRun, 'guards-sent');",
      "lap(postRun, 'guards-asklines');",
      "lap(postRun, 'guards');",
    ];
    const at = parts.map((part) => chat.indexOf(part));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('a research that ran every level says its ways in and its spend', () => {
    expect(research).toContain('ran all ${done.length} of ${specs.length} ');
    expect(research).toContain('levels — ${ways} ways in, ${spent} tokens spent');
  });
});
