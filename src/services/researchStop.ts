import { query } from '../db/postgres/client';
import { getPrice } from './costLedger.service';

/**
 * Misho, 30 Nov: „remove the three choices. Spend at most 250 tokens, or find
 * three ways through the owner's own contacts to the person or company wanted.
 * The point is to bring a result, not to save requests; if it can bring one in
 * fewer tokens, it does." The automatic depth runs its levels cheapest first
 * and, before each next level, asks these two questions.
 */
export const RESEARCH_TOKEN_CEILING = 250;
export const WAYS_ENOUGH = 3;

const PERCENT = 100;
const SPEND_TIMEOUT_MS = 4_000;

/** Pure: whether the research may stop — enough ways in, or the ceiling reached. */
export function researchHasEnough(ways: number, spentTokens: number): boolean {
  return ways >= WAYS_ENOUGH || spentTokens >= RESEARCH_TOKEN_CEILING;
}

/** Pure: a cost in dollars as the owner's tokens, the way the wallet counts them (debitRun). */
export function asTokens(costUsd: number, usdPerToken: number, overheadPct: number): number {
  if (costUsd <= 0 || usdPerToken <= 0) return 0;
  return Math.ceil((costUsd * (1 + overheadPct / PERCENT)) / usdPerToken);
}

/**
 * The research's own spend so far, in tokens: what this conversation booked
 * since the research began outside any run (a run's spend carries its run id;
 * the research's searches and page reads carry none). Fails towards zero
 * spent, so a failed read never stops a research that has found nothing yet.
 */
export async function researchSpentTokens(threadId: number, since: Date): Promise<number> {
  try {
    const [spent, usdPerToken, overheadPct] = await Promise.all([
      query<{ usd: string | null }>(
        `SELECT SUM(cost_usd) AS usd FROM usage_events
          WHERE thread_id = $1 AND run_id IS NULL AND created_at >= $2`,
        [threadId, since],
        SPEND_TIMEOUT_MS,
      ),
      getPrice('tokens.usd_per_token'),
      getPrice('infra.overhead_pct'),
    ]);
    return asTokens(Number(spent.rows[0]?.usd ?? 0), usdPerToken, overheadPct);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[full-research] thread ${threadId}: spend not read:`, (err as Error).message);
    return 0;
  }
}
