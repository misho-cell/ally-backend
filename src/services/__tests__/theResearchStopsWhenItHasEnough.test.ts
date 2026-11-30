import { readFileSync } from 'fs';
import { join } from 'path';
import { asTokens, RESEARCH_TOKEN_CEILING, researchHasEnough, WAYS_ENOUGH } from '../researchStop';
import { DEPTH_CARD_ON, DEPTH_SIZES, ResearchDepth } from '../researchDepth';
import { pickedDepthFor } from '../depthFirst';
import { LevelFindings, ResearchLevel, waysFoundIn } from '../fullResearch.service';

/**
 * Misho, 30 Nov: no depth card; at most 250 tokens, or three ways in through
 * the owner's own contacts, whichever comes first — the point is a result.
 */
describe('the automatic research', () => {
  it('replaces the card: nothing is asked and every request gets the automatic depth', () => {
    expect(DEPTH_CARD_ON).toBe(false);
    expect(pickedDepthFor(987_654)).toBe(ResearchDepth.Auto);
    expect(DEPTH_SIZES[ResearchDepth.Auto]).toEqual(DEPTH_SIZES[ResearchDepth.Deep]);
  });

  it('stops at three ways in, or at the ceiling, and not before', () => {
    expect(WAYS_ENOUGH).toBe(3);
    expect(RESEARCH_TOKEN_CEILING).toBe(250);
    expect(researchHasEnough(2, 249)).toBe(false);
    expect(researchHasEnough(3, 0)).toBe(true);
    expect(researchHasEnough(0, 250)).toBe(true);
  });

  it('counts the spend as the wallet does', () => {
    // 1 token = $0.01, 10 % overhead: a $0.015 search is 2 tokens, rounded up.
    expect(asTokens(0.015, 0.01, 10)).toBe(2);
    expect(asTokens(2.27, 0.01, 10)).toBe(250);
    expect(asTokens(0, 0.01, 10)).toBe(0);
  });

  it('counts own contacts in the field and the people reached through them', () => {
    const own: LevelFindings = {
      level: ResearchLevel.Own,
      result: {
        results: [
          { phone: '+995500000201', name: 'A', tags: ['იურისტი'], in_your_contacts: true },
          { phone: '+995500000202', name: 'B', tags: ['მეზობელი'], in_your_contacts: true },
        ],
      },
    };
    const second: LevelFindings = {
      level: ResearchLevel.Second,
      result: { results: [{ phone: '+995500000203', name: 'C' }] },
    };
    expect(waysFoundIn([own], 'იურისტი')).toBe(1);
    expect(waysFoundIn([own, second], 'იურისტი')).toBeGreaterThanOrEqual(2);
    expect(waysFoundIn([], 'იურისტი')).toBe(0);
  });

  it('checks before each next level, at the automatic depth only', () => {
    const source = readFileSync(join(__dirname, '..', 'fullResearch.service.ts'), 'utf8');
    expect(source).toContain('request.depth === ResearchDepth.Auto');
    expect(source).toContain('while (next < specs.length && !(await enough()))');
  });
});
