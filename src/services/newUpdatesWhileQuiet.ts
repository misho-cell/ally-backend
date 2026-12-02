import { randomUUID } from 'crypto';
import { filterStaleDebriefs } from './debrief.service';
import { sendPushNotification } from './notification.service';
import { OWNER_TALK_QUIET_MINUTES } from './ownerTalkingElsewhere';
import {
  getPendingUpdates,
  GoalWithNewUpdates,
  goalsWithNewDueUpdates,
  NEW_UPDATES_FROM,
} from './pendingUpdates.service';
import { RUN_STRINGS } from './runLanguage';
import { threadLanguage } from './threads.service';
import { sendGoalNewsToWhatsapp, takeNewsCards } from './whatsappReplies.service';

/**
 * Misho, 2 Dec: „only the new ones, when I am not using the chat; from now on,
 * remind me of what comes; not the old ones".
 *
 * A goal's waiting items no longer come out under an answer in another
 * conversation (f596d19a). The ones made from now on are sent by themselves,
 * in their goal's own conversation, once the owner has typed nothing for a few
 * minutes; the app rings, and WhatsApp gets the text, as with any goal news.
 */
const PUSH_PREVIEW_MAX_CHARS = 120;
const PREVIEW_ELLIPSIS = '…';

/** Pure: the lock-screen line for what went out. */
export function pushPreview(texts: readonly string[]): string {
  const first = (texts[0] ?? '').replace(/\s+/g, ' ').trim();
  return first.length > PUSH_PREVIEW_MAX_CHARS
    ? first.slice(0, PUSH_PREVIEW_MAX_CHARS - 1).trimEnd() + PREVIEW_ELLIPSIS
    : first;
}

async function deliverForGoal(goal: GoalWithNewUpdates): Promise<boolean> {
  const { user_id: userId, task_id: taskId, thread_id: threadId } = goal;
  const due = await getPendingUpdates(userId, { taskId, createdFrom: NEW_UPDATES_FROM });
  const items = await filterStaleDebriefs(userId, due);
  if (items.length === 0) return false;
  const language = await threadLanguage(threadId).catch(() => 'ka' as const);
  const { deliverPendingMessages } = await import('./chat.service');
  const texts = await deliverPendingMessages(userId, threadId, randomUUID(), language, items);
  if (texts.length === 0) return false;
  void sendPushNotification(
    userId,
    {
      title: RUN_STRINGS[language].goalNewsPush.title,
      body: pushPreview(texts) || RUN_STRINGS[language].goalNewsPush.body,
      url: `/chat/${threadId}`,
    },
    // As any goal news (Misho, 21 Nov): the app rings; WhatsApp gets the words below.
    { notInWhatsapp: true },
  ).catch(() => undefined);
  // Delivery held these same texts as cards for the goal's next news; they are this news.
  takeNewsCards(Number(userId), threadId);
  void sendGoalNewsToWhatsapp(Number(userId), threadId, texts.join('\n\n'), goal.title);
  return true;
}

/** Sends each quiet owner's new goal items in their goal's conversation; how many goals told. Never throws. */
export async function sendNewUpdatesWhileQuiet(): Promise<number> {
  let told = 0;
  try {
    const goals = await goalsWithNewDueUpdates(NEW_UPDATES_FROM, OWNER_TALK_QUIET_MINUTES);
    for (const goal of goals) {
      try {
        if (await deliverForGoal(goal)) told++;
      } catch (err: unknown) {
        // eslint-disable-next-line no-console
        console.error(`[quiet-updates] goal ${goal.task_id}:`, (err as Error).message);
      }
    }
  } catch (err: unknown) {
    // eslint-disable-next-line no-console
    console.error('[quiet-updates] goals not read:', (err as Error).message);
  }
  if (told > 0) {
    // eslint-disable-next-line no-console
    console.log(`[quiet-updates] sent new items for ${told} goal(s)`);
  }
  return told;
}
