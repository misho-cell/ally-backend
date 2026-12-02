/**
 * Ops, 2 Dec (thread 86461): a second „search again" in one goal, three minutes
 * after the first, started a second full research while the first still ran.
 * Both stopped, both judged, two cards landed 46 seconds apart, and the levels'
 * logs were interleaved past telling apart.
 *
 * Misho's rule (1 Dec) stands: every search asked for gets its long answer. So
 * a conversation runs one research at a time; a request that comes while one
 * runs waits its turn, and only the newest waiting one runs (a third ask
 * replaces the second, it does not queue behind it).
 */
type Research = () => Promise<void>;

const running = new Set<number>();
const waiting = new Map<number, Research>();

function runInTurn(threadId: number, research: Research): void {
  running.add(threadId);
  void research()
    .catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.error(`[full-research] thread ${threadId}: research failed:`, (err as Error).message);
    })
    .finally(() => {
      running.delete(threadId);
      const next = waiting.get(threadId);
      if (next === undefined) return;
      waiting.delete(threadId);
      runInTurn(threadId, next);
    });
}

/** Runs the research now, or after the one this conversation is running; true when it ran now. */
export function researchInTurn(threadId: number, research: Research): boolean {
  if (running.has(threadId)) {
    waiting.set(threadId, research);
    // eslint-disable-next-line no-console
    console.log(
      `[full-research] thread ${threadId}: a research is running — this one waits its turn`,
    );
    return false;
  }
  runInTurn(threadId, research);
  return true;
}

/** Tests only: forget every turn. */
export function forgetTurns(): void {
  running.clear();
  waiting.clear();
}
