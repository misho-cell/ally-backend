import { query } from '../db/postgres/client';
import { deleteMyAccount, ErasureReport } from './privacyRights.service';

/**
 * Misho, 23 Dec: „ამ ნომერს სატესტოდ ვიყენებთ … წაშალო ამ ნომერზე მონაცემები
 * ისე რომ თავიდან დავიწყოთ". A team member's own number, used to try sign-up
 * from scratch, is erased by the same erasure a person runs on themselves
 * (privacyRights.deleteMyAccount), and the number is handed back: the
 * do-not-contact row that erasure writes is lifted, because the owner of the
 * number is the one asking to start again.
 *
 * Only on Misho's word for that account, registered in ADMIN_WRITE_OPERATIONS
 * first. dryRun reports what would go and changes nothing.
 */
const ERASE_TIMEOUT_MS = 8_000;

export interface AdminEraseOutcome {
  readonly ok: true;
  readonly dryRun: boolean;
  readonly erasure: ErasureReport;
  readonly numbersFreed: number;
}

export type AdminEraseResult = AdminEraseOutcome | { readonly ok: false; readonly refusal: string };

async function liveAccountDigits(userId: number): Promise<string[] | null> {
  const account = await query<{ deleted: boolean }>(
    'SELECT "deletedAt" IS NOT NULL AS deleted FROM "User" WHERE id = $1',
    [userId],
    ERASE_TIMEOUT_MS,
  );
  const row = account.rows[0];
  if (!row || row.deleted) return null;
  const phones = await query<{ phone: string }>(
    'SELECT phone FROM "UserPhone" WHERE "userId" = $1',
    [userId],
    ERASE_TIMEOUT_MS,
  );
  return [...new Set(phones.rows.map((r) => r.phone.replace(/\D/gu, '')).filter(Boolean))];
}

async function liftOptOuts(digits: readonly string[]): Promise<number> {
  if (digits.length === 0) return 0;
  const lifted = await query(
    `DELETE FROM phone_optouts WHERE phone_digits = ANY($1::text[]) AND reason = 'account_deleted'`,
    [digits],
    ERASE_TIMEOUT_MS,
  );
  return lifted.rowCount ?? 0;
}

/** Erases a live account and gives its numbers back for a fresh sign-up. */
export async function eraseAccountForRetest(
  userId: number,
  dryRun: boolean,
): Promise<AdminEraseResult> {
  const digits = await liveAccountDigits(userId);
  if (digits === null) return { ok: false, refusal: 'no live account with that id' };
  const erasure = await deleteMyAccount(String(userId), dryRun);
  if (dryRun) return { ok: true, dryRun, erasure, numbersFreed: digits.length };
  await liftOptOuts(digits);
  return { ok: true, dryRun, erasure, numbersFreed: digits.length };
}
