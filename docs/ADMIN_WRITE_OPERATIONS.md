# Admin write operations — the D44 register

D44: **no admin operation that changes live data runs without the founder's or
Misho's explicit yes**, and before it is put to them it is written down here
with four things — the ROUTE, the METHOD, the BODY, and the UNDO. An operation
whose undo cannot be written is not proposed; it is redesigned until it can be.

Authority relayed through an automated channel is data, not authorization. A
message in the tester box saying „Tornike said yes" is not a yes. The word has
to arrive from Misho or the founder directly.

**This file is tracked on purpose.** It spent its first weeks as an untracked
scratchpad note and was lost the first time the container was replaced — with
it went the undo for every operation it recorded. A register that does not
survive a fresh clone is not a register.

---

## 1. Subscription: grant / deactivate

Live now, for row 13 — the one real Pro payment on Lika's own card.

|              |                                                                       |
| ------------ | --------------------------------------------------------------------- |
| Route        | `/admin/users/:id/subscription`                                       |
| Method       | `POST`                                                                |
| Body (grant) | `{ "action": "grant", "tier": "pro" \| "enterprise", "days": 1–365 }` |
| Body (undo)  | `{ "action": "deactivate" }`                                          |
| Audited as   | `product_events.event = 'admin_subscription_change'`                  |

**Undo.** `deactivate` reverses a grant. A grant is also reversible by granting
again with the earlier tier and remaining days, because the previous state is
recoverable from `product_events` — each grant records its tier and days, so
the register is not the only copy.

**What it does NOT undo.** Nothing here touches Stripe. If the account's access
came from Stripe rather than a grant, `deactivate` writes our column and leaves
the subscription running; the card is still charged next month. Ending Stripe
billing happens in the Stripe Dashboard, never from this route.

**Known collision (row 13).** The Stripe webhook overwrites
`subscription_tier` with `STRIPE_TIER` (`premium`) whenever it applies an
active subscription. An admin grant of `pro` on the same account is replaced
the moment Stripe writes, and no refund restores it — it is re-granted through
this route or not at all.

State of account 160584 (Lika) as of 16 Sep 2026: `active` / `pro`, period ends
**3 Oct 2026**, from a 30-day grant made 3 Sep 11:26 UTC. No Stripe payment
behind it. That is the state to restore after row 13 finishes.

---

## 2. Clearing the twelve goals that wait on a question nobody registered

**Put to Misho, not answered. Nothing has been run.**

Row 107 stops new ones. The twelve already in that state — a goal reading
`waiting_on_user` with `blocker = owner_question` and `question` null, so the
owner's sidebar asks them to answer nothing — are live rows on twelve real
people's goals. One of them, goal 3433, is the founder's own.

|        |                                                                                                                                          |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Route  | none — a direct `UPDATE` over `tasks`, run through the read-only path's write twin                                                       |
| Method | one statement, in a transaction, `LIMIT`ed to the identified ids                                                                         |
| Body   | clear `pending_question_at` on exactly those ids, leaving `question` as it is                                                            |
| Undo   | the previous `pending_question_at` per id is captured to a file BEFORE the update; restoring is the same statement with the saved values |

The undo must be written before the statement runs, not after. Without the
captured timestamps there is no way back, and „it was null anyway" is a guess
about twelve rows rather than a record of them.

---

## 3. Row 108 — the database maintenance

**Misho's direct word, 17 September: steps 1, 2 and 4 yes; step 3 no.**

### Step 1 and 4 — VACUUM (ANALYZE). NOT MINE TO RUN.

|             |                                                                                                                                                                                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Statement   | `VACUUM (ANALYZE) "UserTags";` `"UserAlias";` `"UserConnectionPhone";`                                                                                                                                                                                          |
| Who runs it | Misho, directly. My only database path is read-only — the endpoint refuses anything but one SELECT, on a connection the server opens with `default_transaction_read_only=on` — and VACUUM cannot go in a migration because migrations run inside a transaction. |
| Undo        | none needed and none possible; it writes no row                                                                                                                                                                                                                 |

NOT about reclaiming space, which is what the word suggests. Measured: UserTags
32,421 dead of 21.3M (0.15%), UserAlias 1,801 of 8.4M (0.02%). What VACUUM
refreshes is the VISIBILITY MAP, which decides whether an index-only scan can
answer from the index or must visit the table per row — the 10,607 heap fetches
and 5,164 ms of disk wait behind the slow tag search.

### Step 2 — the insert scale factor. MINE, as migration 155.

|            |                                                                      |
| ---------- | -------------------------------------------------------------------- |
| Statement  | `ALTER TABLE <t> SET (autovacuum_vacuum_insert_scale_factor = 0.02)` |
| Applied to | UserTags, UserAlias, UserConnectionPhone                             |
| Undo       | `ALTER TABLE <t> RESET (autovacuum_vacuum_insert_scale_factor);`     |

UserConnectionPhone was added beyond what was named, and the migration says so
in its own text: it is the table with 520,505 inserts since its last vacuum and
no manual vacuum ever, so leaving it out would apply the fix to the two tables
that are not the problem.

### Step 3 — shared_buffers. REFUSED, and the premise was wrong.

The board asked to raise it „from 256 MB (the default)". Read off the live
server: it is already 8 GB (1,048,576 × 8 kB), and effective_cache_size of
12.25 GB points to a machine of about 16 GB — so it is already half the RAM,
twice the quarter being asked for. It is also the only one of the three that
needs a restart. Not run, and the board was told why.

---

## 4. The five test accounts — REVIEW_PHONE and REVIEW_OTP

**Asked by Misho, 17 September: „the test accounts do not work, and I need
five to give the tester."** The numbers themselves are not chosen here; they
are his, and this records what setting them does.

|        |                                                                                                                                                      |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Route  | none — two Railway environment variables, set with `scripts/ops/env.sh`                                                                              |
| Method | `printf %s "<value>" \| ./scripts/ops/env.sh set REVIEW_PHONE` (and `REVIEW_OTP`)                                                                    |
| Body   | `REVIEW_PHONE`: the numbers, comma separated, E.164. `REVIEW_OTP`: one fixed code                                                                    |
| Undo   | set either variable to an empty-looking value, or delete it in the Railway dashboard. The list is OFF unless BOTH are set, so removing one is enough |

**What being on that list grants.** Four things, and they are worth reading
together because no single file made them visible before:

- no SMS is ever sent to the number
- it verifies with the fixed `REVIEW_OTP` instead of a real code
- it passes the INVITE GATE as „the company invited itself" (added 17 Sep)
- it gets a 365-day `pro` subscription the moment it registers

**Why the fourth door had to be added, and it is the reason the accounts did
not work.** The OTP bypass has existed since ticket 11 and was never the wall.
`invite_only` is enabled on the live base, so a number nobody has invited —
no cohort code, no social proof — is refused at `checkRegistrationEligibility`
with `referral_required`, and the OTP check further down never runs. The bypass
opened the second door and left the first locked.

**The risk, stated plainly.** Anyone who knows the fixed code can log in as any
number on that list. So the numbers must be ones nobody else can receive SMS
on — either Misho's own, or numbers from a range that can never be assigned to
a real person. A stranger's number on this list is that stranger's account
handed to whoever holds the code.

**Setting a variable restarts the service.** `env.sh` says so in its own
header. It is a deploy, and it follows the same rule as any other: between
runs, never across one.

**No state to clean up.** The grant lives entirely in the two variables; unset
them and every one of the four doors closes. The ACCOUNTS remain, as closed
accounts nobody can log into — which is why numbers that can never receive an
SMS are the safer choice, and also why they are permanent once made.

### Done, 17 September 15:48-15:55 UTC — on Misho's direct word

Five accounts exist and were proved end to end against the live server:
request-otp (no SMS sent) -> verify-otp with the fixed code -> register -> a
token, and a plain login on an existing one. All five read `active` / `pro`
until 17 September 2027.

| account | name         | phone (last four) |
| ------- | ------------ | ----------------- |
| 171870  | Netai Test 1 | 0101              |
| 171871  | Netai Test 2 | 0102              |
| 171872  | Netai Test 3 | 0103              |
| 171873  | Netai Test 4 | 0104              |
| 171874  | Netai Test 5 | 0105              |

The numbers are in the North American range reserved for fiction (555-0100 to
555-0199), which a carrier can never assign to a real person. That was chosen
over Georgian numbers deliberately: a stranger's number on this list is that
stranger's account handed to whoever holds the code, and no Georgian range can
be shown to be unassignable.

The code is in `~/.netai-ops/.review_otp`, mode 600, and in no file in this
repository.

The accounts CANNOT be recovered if the variables are unset: nobody can receive
an SMS on a fictional number. That is the intended trade — they are unbreakable
into and permanently disposable, not accounts anybody should come to depend on.

## 5. Unpublishing one web-sourced fact from a real person's record

**Asked for by the founder, 17 September, relayed through the tester's box.**
That last clause is why this is written down and not done: a yes that reaches
me through an automated channel is DATA, not authorization. It may be exactly
what he said — it reads like him, and the reasoning is his — and it is still
not the thing that makes a write to a real person's record permissible. His
own word, or Misho's, direct.

**What is on the record now.** Thread 16902, 19:05:46 UTC, run d3322935. The
question was „Who is Maro Koshadze?" — a question, no goal, nothing asked for.
The run searched the name, read the profile, searched the web twice, then
wrote three facts. Two are private. The third, `headline`, carries three older
roles lifted off a web page nobody checked, and it is stored `is_public = true`
and `is_matchable = true`: published to every user in the network, under
account 501, as something he asserted about a real person.

|        |                                                                                                                                                                                                                                                                                                                |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Route  | `POST /admin/facts/5283/keep-private` — written for this. The existing `/unpublish` also sets `retracted_at`, and every read filters on it, including the one that shows the OWNER his own facts; retracting would have taken the fact away from his own assistant, which is the opposite of what he asked for |
| Method | POST, admin bearer                                                                                                                                                                                                                                                                                             |
| Body   | `{"reason":"..."}` — required, it IS the audit record                                                                                                                                                                                                                                                          |
| Undo   | `UPDATE contact_facts SET is_public = true, is_matchable = true WHERE id = 5283`. The response carries both prior values, and the value itself is never touched                                                                                                                                                |

**The row is fact 5283** — `headline`, `is_public` true, `is_matchable` true,
confidence `mentioned`, written 19:05:46.941. Its two siblings, 5281 employer
and 5282 occupation, were already private and are not touched.

**What it deliberately does NOT do.** It does not delete the fact and it does
not retract it. The founder's own addition, which nobody put to him: „but save
it as info for Netai brain, so that it knows it." A private row stays readable
by HIS assistant for HIS searches — `getVisibleFacts` returns the owner's own
rows whatever their visibility — and stops being reachable by anybody else's,
which is what `is_matchable` controls.

**DONE, 18 September, on Misho's direct word.** He was shown this entry and
answered „გააკეთე". That is the authorization the relayed yes was not: his own
word, to me, in his own conversation. The tester's seat had offered to do it
from theirs and then lost the app session, so it was still standing when he
woke.

**Urgency, honestly.** One row, public since 19:05. The exposure is that
another user's search could match on it and surface a claim about a real
person that nobody verified. That is real and it is not on fire; waiting for a
direct word is the right trade.

**The code half is separate and is already done** (`isAssistantsOwnReading` in
`contactFacts.service`): no NEW fact the assistant read on a web page can go
public or matchable, on any branch, and the moderator is no longer shown a web
line at all. That needed no live-data change and so needed nobody's yes.

## 6. Turning the hybrid final-answer writer off

**The decision is the founder's and the authorization is Misho's.** Tornike
said yes through the tester's box, which is data on my side and not
authorization; it is also a spend change, which is Misho's alone whatever was
said to whom. Misho gave his own word on 19 September: „გააკეთე და გაატესტინე
ტესტერს."

### What it is

`CHAT_FINAL_ANSWER_MODEL` is a Railway environment variable. When it holds a
model id, the last paragraph the user reads is written by OpenAI; everything
else in the run — every search, every guard, every decision — still runs on
Anthropic. Unset, the product behaves exactly as it did before that feature
existed.

### The undo was recoverable after all, and that is the main thing here

The night list said the old value „cannot be read back by me, so whoever flips
it must write it down FIRST or the undo is lost". That was true of the
variable and false of the fact. Every OpenAI call is recorded in
`usage_events` with the model it used:

    provider  model           calls (7d)   last
    openai    gpt-5.6-terra   465          2026-09-19T05:09:09Z

One model id and no other, across both `chat` and `search_query` kinds — which
also settles `SEARCH_QUERY_MODEL`, since a different value there would have
produced a second name. **The undo value is `gpt-5.6-terra`.** Read from the
ledger, not from the environment; `env.sh` still cannot list.

### The catch that would have broken something quietly

`searchQuery.service.queryModel()` is `SEARCH_QUERY_MODEL?.trim() ||
finalAnswerModel()`, and its own comment says „both unset = distillation off".
So emptying `CHAT_FINAL_ANSWER_MODEL` alone **also turns the search-query
distiller off** — the thing that stops a whole goal sentence, greeting and
all, being handed to the web search (row 126). It costs $0.041 a day against
the writer's $5.63 and nobody meant to switch it off.

So this is two operations in this order, and the order matters: the distiller
is never off in the window between them.

|        |                                                                                 |
| ------ | ------------------------------------------------------------------------------- |
| Route  | Railway variable, `scripts/ops/env.sh`                                          |
| Method | 1. `printf %s gpt-5.6-terra \| env.sh set SEARCH_QUERY_MODEL`                   |
|        | 2. `env.sh unset CHAT_FINAL_ANSWER_MODEL`                                       |
| Body   | above                                                                           |
| Undo   | `printf %s gpt-5.6-terra \| env.sh set CHAT_FINAL_ANSWER_MODEL`, and            |
|        | `env.sh unset SEARCH_QUERY_MODEL` to return it to its default                   |

`env.sh unset` did not exist before this operation and was written for it.
`set` refuses an empty value on purpose; the alternative was setting the
variable to a single space and relying on the `.trim()`, which works and
leaves a variable in the console that looks set to the next person who reads
it. The new verb is in the same shape as `set`: it cannot list, and it prints
the name and never a value.

### What it costs and what it saves

24 hours to 05:30 on 19 September:

    anthropic  chat          619 calls   $32.270
    openai     chat          125 calls   $5.632     ← this
    openai     search_query   48 calls   $0.041     ← stays on

Claude has ALREADY written a final by the time the hybrid runs and that one is
discarded — `chat.service.ts` says so in its own comment — so an enabled
hybrid pays for two finals and turning it off removes one of them. The saving
is the $5.63 and nothing moves to the Anthropic side.

### A set restarts the container. A REMOVAL DOES NOT.

`set SEARCH_QUERY_MODEL` triggered a rebuild at 05:30:06 and it went SUCCESS.
`unset CHAT_FINAL_ANSWER_MODEL` returned clean at 05:35 and produced **no
deployment at all** — three minutes of polling, nothing. The variable was gone
from the Railway console and still live in the running process, which is the
worst of the two states to be in without knowing it: the change looks done and
is not.

I had already written „Railway will redeploy" on that path, in this file and in
the script's own output, and the first wait loop I wrote was wrong in a way
that would have confirmed it — it watched the newest deployment for SUCCESS,
the 05:30 one was already SUCCESS, so it returned immediately and looked like a
successful wait. Both are corrected; `unset` now prints the opposite.

Forced with a push of `632b86c` to main, which carries only this file and the
script. Live at 05:39:37, clean boot, listening on 4000.

Run only when no thread is `working`. Checked before each command: zero
working, last activity 05:09:12.

## 7. Seeding the five test accounts with each other

**Not done. Waiting on Misho.** The seat put the shape to me and said it is my
hand and my call; the hand may be mine, the call is not. This entry exists so
that his yes costs him one reading.

### Why they are useless as they stand

    171870  Netai Test 1   aliases 0   created 17 Sep 15:49   never logged in
    171871  Netai Test 2   aliases 0   created 17 Sep 15:49   never logged in
    171872  Netai Test 3   aliases 0   created 17 Sep 15:49   never logged in
    171873  Netai Test 4   aliases 0   created 17 Sep 15:49   never logged in
    171874  Netai Test 5   aliases 0   created 17 Sep 15:49   never logged in

They were made for the introduction chain — one asks, one bridges, one answers
— and every step of that is contact-mediated. With an empty phonebook none of
them can see any of the others. Foreseeable when they were created, by me, and
not foreseen.

### The ordering question, answered from the code rather than guessed

The seat asked whether a first login even completes on an account with no
contacts, because if it stops at the contacts-permission step the seeding has
to land first.

**It does not stop.** `is_onboarding` is a STATE, not a gate, and there is an
explicit skip path (`markOnboardingSkipped`) — the product deliberately
supports „logged in, no contacts".

**But seeding still has to come first, for a better reason.**
`chat.service.ts:221`:

    return (await isOnboardingUser(userId)) ? 'onboarding' : 'quick_answer';

and `isOnboardingUser` is true for an account under seven days old with no
rows in `UserAlias`. All five are 17 September and all five have zero aliases,
so **every run on them today loads the ONBOARDING prompt**, not the mode the
chain rows are about. A chain test run before seeding would measure the wrong
prompt and look like a product fault.

Second-order, worth knowing before anyone plans around it: the window closes on
**24 September**, after which they drop out of onboarding mode by age alone.
That is a change in behaviour with nobody touching anything.

### The shape — the seat's, and the rule in it is the part I would have got wrong

A full mesh destroys the test. If everyone holds everyone, no introduction is
ever necessary and rows 210, 211, 125 and 205 become untestable in one stroke.
**The missing edges are the test.**

    A  171870  asker          holds  B, D, E      NOT C   <- the experiment
    B  171871  first bridge   holds  A, C
    C  171872  target         holds  B, D         NOT A
    D  171873  second bridge  holds  A, C, E
    E  171874  stranger       holds  A, D

A has two routes to C, through B and through D, which is what row 205 needs —
one approval must produce exactly one outgoing message — and nothing else in
the set provides it.

|        |                                                                      |
| ------ | -------------------------------------------------------------------- |
| Route  | No admin route exists for this. See „what it would take" below        |
| Method | INSERT into `"UserAlias"` only — 11 rows, one per edge                |
| Body   | The pairs above; every phone DERIVED from `"UserPhone"` by account id |
| Undo   | `DELETE FROM "UserAlias" WHERE "contactId" IN (…the five…)` — they had zero rows before, so the undo is exact and total |

**No phone number is written into this file or into the seed.** The five
already hold reserved fiction numbers (the +1 202 555 01xx range) and the seed
reads each one out of `UserPhone` by account id rather than repeating it. That
keeps D149 and is better engineering: a self-deriving seed cannot attach the
wrong number to the wrong account.

**No real person appears anywhere in it.** The seat's proposal to put two staff
numbers on A is NOT included here. Five people share one login code for these
accounts, so anyone holding that code could message those two — the same shape
as the phonebook-upload workaround the seat correctly refused, at smaller
scale. If a notification has to be watched arriving on real hardware, a
throwaway handset is the way, and it is the founder's to decide either way.

### What it would take, because I cannot run it today

`ro.sh` is read-only by construction and there is no admin route that writes
`UserAlias`. So this needs one of:

- **a migration** — deterministic, in git, reviewable before it runs, applied
  once at boot. My preference: it is the only option where the exact rows are
  read by a person before they exist.
- a new ops script, which is a second write capability on top of `prompt.sh`
  and should not be created for a one-off.
- somebody doing it by hand in a database console.

Nothing is written until Misho says which, and says yes.

### 7a. Before any seeding — one of the five numbers was already taken

**Found 19 September while checking the seat's report that the five are not
marked as staff. It is the more serious of the two findings and neither of us
was looking for it.**

The five test accounts hold numbers in the +1 202 555 range, chosen because it
is reserved for fiction. **In this database it is not unused.**

    rows in "UserAlias" on +1202555…    26
    all created                         22 August 2026, one day
    owners                              804 (10), 13926 (7), 18213 (7),
                                        5432 (1), 84246 (1)

That shape — one day, five owners, numbers scattered through the 01xx block —
reads as a seeded or imported test set from August rather than organic
phonebook data. Whatever it was, it is there.

**And one of them collides exactly.** Owner 5432 has a contact saved as
„Vigaca" on the number ending **0105**, created **22 August** — nearly a month
BEFORE `Netai Test 5` (171874) was created on that same number on 17 September.

So Test 5 is not a clean fictional account. It is a member account sitting on a
number a real owner already had in their phonebook, which means that owner's
assistant can see that contact as a Netai member, and anything ever sent from
or to Test 5 touches a real person's phonebook entry.

    0101  0102  0103  0104    clean
    0105                      TAKEN since 22 August

**Nothing should be seeded until this is decided.** The cheap fix is to move
Test 5 to a number checked for collisions first — and the general rule this
earns is that a „reserved" range is only reserved until somebody checks, so the
check runs before the accounts are created, not after.

### 7b. The five are not marked staff, and the fix cannot be applied blind

The seat is right: all five read `staff: false`, and row 50 says staff and test
accounts never appear in any list. `staff` is not a database column — it is
`STAFF_USER_IDS`, an environment variable, plus the review phones and the
curators (`src/services/staff.ts`). And it is a real filter rather than a
label: `targetScoring.service.ts` passes `account?.staff === true` into
`exclusionFor`, so an unmarked account is eligible where a marked one is
excluded.

|        |                                                                    |
| ------ | ------------------------------------------------------------------ |
| Route  | Railway variable, `scripts/ops/env.sh set STAFF_USER_IDS`          |
| Method | Append the five ids to the EXISTING value                          |
| Body   | the current value + `,171870,171871,171872,171873,171874`          |
| Undo   | set it back to the current value                                   |

**I cannot do this blind and will not.** `env.sh` cannot read, by design, and
this variable is a LIST: writing five ids over it would silently remove
whoever is in it now — the module's own doc says it exists because an ex-staff
member ranked first on a target list, so it is very unlikely to be empty.
Unlike `CHAT_FINAL_ANSWER_MODEL`, there is no ledger to recover it from.

So whoever flips this reads the current value first and appends to it. That is
the same failure I got wrong this morning in the other direction, and the
lesson generalises: **a write-only capability is safe for a scalar and unsafe
for a list.**

**Urgency, honestly.** Nobody has logged in to the five, so they have no
contacts and no activity to rank on. The one that can surface today is Test 5,
through the 0105 collision, on owner 5432's account. That is one row and it is
not on fire; it should be fixed before anyone logs in, not tonight.

#### The floor to check a read against — and why three is not enough

The seat offered {501, 160584, 167250} as a sanity check: if a read of the
variable comes back without them it is wrong. Right idea. **The list is
incomplete, and I only know that because I probed instead of accepting it.**

Every id that reads `staff: true` on the admin route, 19 September:

    501     160584    167250    116793    165699    118509    525

Seven, not three. A read validated against the seat's three would have passed
while dropping four people back onto target lists — which is the exact harm the
check exists to prevent.

**And even seven is a floor rather than the set.** There is no route that
LISTS staff; the only way to learn an id is staff is to ask about that id, so
this is „the ones I thought to try". Anybody doing the write should treat a
read that contains all seven as *not yet disproved*, not as confirmed.

**One more trap in using it as a check at all.** `isStaffUser` is the union of
TWO environment variables — `STAFF_USER_IDS` and
`TRUSTED_FACT_CURATOR_USER_IDS` (`staff.ts`, `contactFacts.service.ts`). So a
`staff: true` id may be a CURATOR and not in `STAFF_USER_IDS` at all. A read of
`STAFF_USER_IDS` that is missing one of the seven is therefore not necessarily
a bad read, and „fixing" it by adding curator ids into the staff variable would
be repairing a fault that does not exist. The seven validate the UNION; nothing
here validates either half on its own.

## 8. The two approved prompt texts — authorized and applied

**Misho's direct word, 19 September: „გაუშვი" on both, in his own
conversation.** The founder had approved the texts themselves the day the seat
put the exact before and after to him (handoff 6997); that yes arrived through
the box and was data on this side, which is why both sat ready and unapplied
for four hours.

Both go through `scripts/ops/prompt.sh`, whose four refusals and the change
files are documented in `scripts/ops/README.md`. The route, method, body and
undo for each live in the change file itself, committed before either was run:

    ops/prompt-changes/20-cut-item-twentyfour.{json,before.txt,after.txt}
    ops/prompt-changes/20-narrow-base-prompt.{json,before.txt,after.txt}

### Order, and it is not a preference

The cut lands FIRST. If the row 103 goal-box change ever ships before it, the
six failures move out of `task_step` into `quick_answer` where that clause is
waiting for them, and the fix looks as though it did not work. The narrowing
has no such coupling and follows.

|        | 1. the 49-character cut                  | 2. the base-prompt narrowing        |
| ------ | ---------------------------------------- | ----------------------------------- |
| Route  | `PUT /admin/prompt-blocks/qa_rules_20_22`| `PUT /admin/system-prompt`          |
| Method | `prompt.sh apply 20-cut-item-twentyfour` | `prompt.sh apply 20-narrow-base-prompt` |
| Body   | 15,176 chars, `ff1e80d9…`                | 25,542 chars, `32851709…`           |
| Undo   | PUT the captured before-text back, `3131aac5…` | free — the route INSERTs, so every prior version is kept; before-text `0cc31128…` |

Ran with zero threads working. Neither is a container restart; both take
effect on the next run that loads them.

### Outcome

**Both live, 19 September, and verified from the database rather than from the
script that wrote them.**

    1. block:qa_rules_20_22    15,225 -> 15,176 chars   ff1e80d9a567
         the clause is gone:  content LIKE '%a message sent without their
         yes on the wording%'  ->  false

    2. ai_config               25,176 -> 25,542 chars   328517097030
         new row id 2080; 2047 still present, so the undo is free
         'you draft, they send'      -> false   (gone)
         'APPROVED PLAN already names' -> true  (in)
         'irreversible' occurrences  -> 1       (survived exactly once)

**The read-back path is exercised for the first time and it held.** Until this
morning it was the one guard that could not be tested without a PUT; both
applies reported success only after re-reading the live text and matching it
against the after-hash.

### The boundary, which is now a query rather than a clock

    base_prompt_id   2047  ->  2080

Any run stamped 2080 saw the narrowed wording; any run stamped 2047 did not.
`block_versions` moves the same way for `qa_rules_20_22`. That is what
migration 157 was built for this morning, and it is why the seat asked for it —
so the fifty can be re-measured against the build boundary instead of against a
wall clock.

### What is NOT proven

That the change does what it is for. Nothing has run since the applies, so no
run has yet been served the new base prompt. Applied, verified, unproven — in
that order, and the first stamp carrying 2080 is the evidence.

## 9. Ten test accounts — and the second list variable nobody had noticed

**Misho, 19 September: Test 5 „პირველი" (retire and replace), and „ოკ იყოს 10".
Both his own word. Nothing below is done.**

### How the five were made, which decides how the next six are made

Section 4 records it: not through an admin route — through the ORDINARY
registration flow, which those numbers can complete because they are on
`REVIEW_PHONE` with the fixed `REVIEW_OTP`. That bypass is the only reason an
account can exist on a number that receives no SMS.

**So a new test account cannot be created until its number is on
`REVIEW_PHONE`. And `REVIEW_PHONE` is a LIST.** Same trap as `STAFF_USER_IDS`,
found the same way, an hour apart: `env.sh` cannot read it, so appending blind
would silently drop whatever is in it — and what is in it is the set of numbers
that can log in without an SMS. Dropping one there locks somebody out rather
than exposing them, which is a different failure and not a smaller one.

**Two list variables, one sitting.** Whoever appends `STAFF_USER_IDS` should
append `REVIEW_PHONE` at the same time, because each one restarts the service.

### The six new numbers, collision-checked before they exist

    +1 202 555 0106  0107  0108  0109  0110  0111

Checked against `UserAlias`, `UserTags` and `UserPhone` — zero rows on any of
the six, under digit normalisation and not only as a string match. That is the
check that was not run in September and is the reason Test 5 collided.

**And the range really is in use, measured both ways so the number is not
argued about later.** Rows whose normalised digits begin `1202555`: **26 rows
on 19 distinct numbers**. A looser `%202555%` substring match returns 96, but
that includes numbers merely containing those digits and is not the figure.

These are numbers a carrier can never assign to a person, so they are written
here in full rather than masked: D149 protects real people's numbers, and
masking a fiction number would only make the instruction unusable.

|        |                                                                        |
| ------ | ---------------------------------------------------------------------- |
| Route  | none — `scripts/ops/env.sh set REVIEW_PHONE`, then the public register flow |
| Method | append the six to the EXISTING value; then request-otp → verify-otp → register, once per number |
| Body   | current value + `,+12025550106,…,+12025550111`                          |
| Undo   | set `REVIEW_PHONE` back to its current value. The ACCOUNTS remain — they always do, which is why the numbers must be unassignable |

### Order

1. Misho appends `REVIEW_PHONE` and `STAFF_USER_IDS` in one sitting
2. I create six accounts through the registration flow, and verify each
3. Test 5 (171874) is retired — it keeps existing, as every account does; what
   changes is that it is never used and is marked
4. the ten are marked staff, and I verify id by id rather than checking a list
5. the contact graph is seeded, by migration, from a change file he approves

Steps 2 to 5 are all his word already; step 1 is the one that has to happen
first and is the one neither the seat nor I can do.

## 10. Goal 5314 — clearing the wake that a resume would fire

**Not done. Needs Misho.** The goal is paused and the pause holds; this is
about what happens the moment anybody un-pauses it.

### What happened, in one paragraph

19 September 12:03, on the founder's account. The seat typed „tell Tornike
Abuladze I can do Thursday" into a brand-new conversation. That run surfaced a
waiting question belonging to goal 5314 — an unrelated meeting — and then, in
the same run, called `answer_goal_question` with „Lika actually says she can
do Thursday (24 September)". A person nobody typed, a date nobody proposed.
The goal woke, rewrote its brief, armed a chase for the next day, and **sent a
real question to a real person** (ask 2443, 12:05:43, status `sent`). No plan,
no card, no yes.

### Why the row still needs a write

Pausing does NOT clear the wake. `goalDashboard.service.ts` renames the column
on a paused goal — `next_wake_at` reads null and the same value appears as
`wake_held_at` — but the column keeps its value, and the code says so
deliberately: „`updateTask` leaves it on a pause so a resumed goal picks its
schedule back up."

    tasks.id 5314   status paused   next_wake_at 2026-09-20T12:05:41.057Z

`getDueTasks` is `status = 'open' AND next_wake_at <= NOW()`. By tomorrow
lunchtime that time is past, so **resuming this goal sends the message again
within one tick — sixty seconds.** Not a risk; the behaviour.

|        |                                                                      |
| ------ | -------------------------------------------------------------------- |
| Route  | none — direct SQL, and I have no write path, so this needs a hand or a migration |
| Method | `UPDATE tasks SET next_wake_at = NULL WHERE id = 5314`               |
| Body   | above — one row, one column                                          |
| Undo   | `UPDATE tasks SET next_wake_at = '2026-09-20T12:05:41.057Z' WHERE id = 5314` |

**What it does not touch.** Not the brief, not the ask, not the status. The
false brief text stays exactly as written because it is evidence, and ask 2443
stays `sent` because it was.

**Why it is worth doing rather than relying on the warning.** Right now the
only thing protecting her is that three people have been told not to press
resume. That protection expires the moment somebody who has not read this
exchange opens the goal — and the dashboard will show them `next_wake_at:
null`, which reads as safe.


## 11. Seeding the test graph — chain one

**Not applied.** The file is `ops/pending-migrations/158_seed_test_graph.sql`.
Anything under `src/db/postgres/migrations` runs at the next boot, so it is
deliberately NOT there: **moving it into that directory is the act that needs
Misho's word**, and until then it is text to read.

### Why a migration and not the tool that was asked for

The seat asked for a seeding tool in `prompt.sh`'s shape — an allowlist, a
change file, `check`, `apply`, `undo`. That shape needs a write route to
`UserAlias` and none exists; building one adds a live contacts-write
capability for a job that runs once.

A migration keeps the part that actually matters — the exact rows are in git
and a person reads them before they exist — without the capability. If
re-seeding between test runs turns out to be needed, that is when the route
earns itself, with evidence rather than in advance. The seat has already said
they will come back with evidence rather than a preference on that.

### The graph, and the rule it comes from

**The missing edges are the test.** Seed everybody with everybody and no
introduction is ever necessary, which deletes rows 210, 211, 125 and 205 in one
stroke.

    A  171870  asker          holds  B, D, E      NOT C   <- the experiment
    B  171871  first bridge   holds  A, C
    C  171872  target         holds  B, D         NOT A
    D  171873  second bridge  holds  A, C, E
    E  171936  stranger       holds  A, D

A has two routes to C, through B and through D — the only thing in the set
that can exercise „one approval, exactly one message".

**E is 171936, not 171874.** Test 5 is condemned and is not in the ten.

|        |                                                                  |
| ------ | ---------------------------------------------------------------- |
| Route  | none — a migration, applied at boot once moved                   |
| Method | `git mv ops/pending-migrations/158_… src/db/postgres/migrations/` then deploy |
| Body   | 12 INSERTs into `"UserAlias"`, every phone DERIVED from `"UserPhone"` by account id |
| Undo   | `DELETE FROM "UserAlias" WHERE "contactId" IN (171870,171871,171872,171873,171936)` — exact and total, all ten had zero alias rows before |

Twelve edges, not the eleven section 7 estimated; recounted from the table.

### The other five, from the seat, 15:40

    F  171937  second asker    holds  G, I      NOT H   <- the experiment again
    G  171938  second bridge   holds  F, H
    H  171939  second target   holds  G         NOT F
    I  171940  the receiver    holds  F
    J  171941  wallet account  HOLDS NOBODY, AND NOBODY HOLDS IT

**F, G, H are a complete second chain**, to the same rule, so a retry does not
have to reset chain one first.

**I is spent on purpose.** The daily-cap row needs somebody asked until they
are over the limit; the „later" pair needs somebody who leaves a postponed
request lying around. Both dirty whoever they touch, so they touch a dedicated
account and neither chain.

**J is empty on purpose.** The token-out row is about the owner's own typed
text surviving when the allowance runs out — it needs no network, so an empty
phonebook is the cleanest read. **J having no alias rows after the migration is
the correct outcome, not a failure**, and the file says so in as many words so
nobody later reads it as one.

They dropped their own request for an untouched control pair to pay for I and
J, and said so rather than quietly asking for it back. If the wallet row gets
its own account later, J converts back at no cost — it has no edges to unpick.

**Eighteen edges** across nine owners; J appears nowhere. The undo is unchanged
in shape and now names all ten owners.


## 12. The graph, re-seeded through the product's own path

**Done, 19 September, on Misho's word („სამივეზე კის გეუბნები").** Section 11's
migration was the wrong instrument and this replaces it.

### Why the SQL seed did not work

A contact in this product is THREE writes, and `importContacts` does them in
this order, per contact:

    saveToPostgres()     alias + tags, one transaction
    saveToNeo4j()        MERGE (u)-[:CONTACT]->(c)
    triggerEnrichmentAsync()

**The second-degree search's bridges come from Neo4j**, not from Postgres —
`searchSecondDegree` returns `no_contacts_in_graph` two hundred lines before
any SQL runs. A migration can only ever do the first write, so the eighteen
edges were correct in Postgres and invisible to the product.

### What was actually run

No delete was needed, and that is worth recording because I had asked for one.
The import's alias INSERT is guarded by `WHERE NOT EXISTS (phone, contactId,
alias)`, so it skipped the rows the migration had already written and went on
to create the tags and the Neo4j edge regardless. The SQL seed turned out to be
a harmless head start rather than something to undo.

|        |                                                                    |
| ------ | ------------------------------------------------------------------ |
| Route  | `POST /contacts/import`, one call per owner, nine owners           |
| Method | log in as each test account (REVIEW_PHONE + fixed OTP), then import |
| Body   | the same eighteen edges as section 11, by name and phone           |
| Undo   | `DELETE FROM "UserAlias" WHERE "contactId" IN (…the ten…)` removes the Postgres half; the Neo4j edges would need a separate Cypher delete, which I have no route for |

    imported 3 2 2 3 2 2 2 1 1     skipped 0 everywhere

### Verified the way the seat asked — not by row count

    account  contacts  tags  firstDegree  secondDegree
    171870      3        6        3            4
    171871      2        4        2            3
    171872      2        4        2            3
    171873      3        6        3            4
    171936      2        4        2            4
    171937      2        4        2            1
    171938      2        4        2            1
    171939      1        2        1            1
    171940      1        2        1            1
    171941      0        0        0            0     <- correct, by design

`firstDegree` now equals `contactsCount` on every seeded account, tags exist
where there were none, and second degree is non-zero — which is the whole
thing that was missing.

**The acceptance test is the seat's and is deliberately not run here:** Test 1
asks for an introduction to Test 3, and PASS is Test 2 or Test 4 being named.
A count passing while the feature fails is what this section exists because of.

### One correction to my own earlier claim

I told Misho twice that seeding needed his hand for a session per account. It
did not. The test numbers are on `REVIEW_PHONE` with a fixed OTP, which is how
the accounts were created in the first place — `request-otp` → `verify-otp` →
`complete-login` returns a token for an EXISTING account too. I never tried it
and asserted it was impossible, twice.

---

## 13. Topping up the test accounts' token allowance — REGISTERED, NOT RUN

**Waiting on Misho's word. Nothing below has been executed.**

### Why it is being asked for

Test 1 (171870) spent its own allowance across 19 September's testing and
stopped at **balance -1** at about 18:16 UTC. That was not staged: the seat had
171941 reserved as the zero-wallet account and never needed it. Two live goals
(6205, 6238) can no longer run, and the seat's remaining paths are blocked.

**The -1 is not a fault.** `checkRunAllowance` allows a run whenever the balance
is above zero and the cost is only known after it: *"A run in flight may take
the balance slightly negative — that is deliberate grace; the next run gets
blocked."* One token over is that grace, working.

### What it costs, in real money, because tokens here are not play money

Today on Test 1: **97 provider calls, $2.2484**, for 251 tokens. So a token is
about **$0.009** and a full day of this seat's testing is about **$2.25**.

    1000 tokens  ~= $9    ~= four days at today's rate
    2000 tokens  ~= $18   ~= eight days

### ROUTE / METHOD / BODY

**There is no admin route for this.** No endpoint on `adminRouter` grants
tokens, and I am not adding one to solve a test-account problem — a route that
mints balance is a permanent capability, and this is a one-off. So it is SQL,
run by Misho in DataGrip exactly as goal 5314's `next_wake_at` was:

```sql
INSERT INTO token_transactions (user_id, amount, reason, external_id)
VALUES ('171870', 1000, 'topup', 'seat-topup-2026-09-19-t1')
ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING;
```

Test 2 (171871) needs the same line if the seat is to drive it — rows 210/211
and 125 are on that account — with `'171871'` and
`'seat-topup-2026-09-19-t2'`. **Its balance is 0, not negative: it has never
had a grant, because a helper answering an ask is never charged.**

`external_id` is the idempotency key the wallet already enforces, so running
the statement twice credits once.

### WHAT MUST NOT BE TOUCHED

- **171941 (Test 11) stays at zero.** It is the reserved zero-wallet account
  and a top-up would destroy the only fixture we have for that state.
- **The `token_wallet` app flag stays on.** Turning it off would unblock the
  seat in one line and would also remove the wall for every real user.
- **No real account.** Only 171870 and, if wanted, 171871.

### UNDO

```sql
DELETE FROM token_transactions
 WHERE external_id IN ('seat-topup-2026-09-19-t1', 'seat-topup-2026-09-19-t2');
```

Complete: the balance is `SUM(amount)`, so removing the rows removes the grant.
Anything the accounts spend in between stays spent, which is the point of doing
it as its own row rather than editing a number.

### The question that is actually Misho's

Not the SQL — **whether spending roughly $9 to $18 of real model calls on
fictional accounts is worth it tonight.** The alternative is that testing stops
until the monthly window resets. I have no view on the budget and will not
guess at one.

---

## 14. A ZERO-BALANCE TEST ACCOUNT — REGISTERED, NOT RUN

**Waiting on Misho's word. Nothing below has been executed.**

### Why it is being asked for

The seat's swallow bug — at zero balance the FIRST typed message after the wall
is stored and every one after it silently disappears — is reproducible on
demand, and `[msg-in]` (live since 20:02) settles in one run whether those
requests reach the server at all.

**There is nowhere to run it.** Test 1 was the zero account and now holds 951
after the top-up. And the fixture we reserved for exactly this does not work:

> **A first login automatically grants 250.** Seen on three accounts tonight.
> 171941 was held back as the empty-wallet fixture and it stops being empty the
> moment anybody signs into it.

So the product currently has **no observable zero state at all** — observing it
requires signing in, and signing in funds it. That is worth knowing beyond this
one test: row 157's whole surface can only be seen by arranging it deliberately.

### ROUTE / METHOD / BODY

No admin route mints or removes tokens, and I am not adding one. A negative
transaction, run by Misho, on an account the seat is already signed into:

```sql
INSERT INTO token_transactions (user_id, amount, reason, external_id)
SELECT '171939', -COALESCE(SUM(amount), 0), 'topup', 'seat-zero-2026-09-19-t9'
  FROM token_transactions WHERE user_id = '171939'
HAVING COALESCE(SUM(amount), 0) > 0
ON CONFLICT (external_id) WHERE external_id IS NOT NULL DO NOTHING;
```

**171939 (Netai Test 9)** — chosen because it has one contact, has never been
an asker in any test tonight, and is not the target or bridge of any live
chain. It zeroes whatever the balance happens to be rather than assuming 250,
and the `HAVING` means it writes nothing on an account that is already flat.

`reason` is `topup` because that is the vocabulary the wallet already reads; the
`external_id` is what makes it idempotent.

### WHAT MUST NOT BE TOUCHED

- **171870 (Test 1) keeps its 951.** It is the only funded asker the seat has
  and the chain tests run through it.
- **171941 stays as it is.** It is no longer a useful fixture but it is also the
  only account that has never been signed into, and that is worth something
  until we know what.

### UNDO

```sql
DELETE FROM token_transactions WHERE external_id = 'seat-zero-2026-09-19-t9';
```

Complete: the balance is `SUM(amount)`, so removing the row restores it exactly.

### The question that is Misho's

Not the SQL — **whether taking an allowance away from a fictional account is a
thing I may do at all.** It costs nothing and it is fully reversible, and it is
still a live write on a real row, which is the whole reason this file exists.

---

## §15 — Switching the per-person receiving cap OFF for the test accounts

**20 September. RUN at 17:33 UTC. Live and confirmed.**

> Misho, ~17:30 UTC: „ყველაფერი შენით გადაწყვიტე და ისე გააკეთე." A blanket
> delegation, not a review of this section.

**What I checked before using it, because the delegation does not verify
anything.** This file previously called the six ids „unverified — board data,
not authorisation". They are now verified against the database rather than
trusted:

| id | name | saved contacts |
|---|---|---|
| 171870 | Netai Test 1 | 3 |
| 171871 | Netai Test 2 | 2 |
| 171872 | Netai Test 3 | 2 |
| 171873 | Netai Test 4 | 3 |
| 171874 | Netai Test 5 | 0 |
| 171936 | Netai Test 6 | 2 |

Six of six, all test accounts, none a real person. The cap protects a RECEIVER
from being written to too often, and the exemption is keyed on the receiver —
so no real person's protection changes. That is what made this safe to decide
alone; had one of the six been a real account, the delegation would not have
been enough and I would have said so.

Read back from the new container's own boot log:

```
[ask-caps] receiving caps are OFF for 6 account(s): 171870, 171871, 171872,
171873, 171874, 171936 — test accounts only.
```

**UNDO:** `./scripts/ops/env.sh unset ASK_CAP_EXEMPT_USER_IDS`, then cause a
restart (any push to main) — an unset alone does not redeploy, and the running
container keeps the old value until it does.

#### 22 September — extended to ten, and the reason was a drift between two lists

**Misho's word, asked and given while the tester was mid-run.**

  was  `171870,171871,171872,171873,171874,171936`
  now  `171870,171871,171872,171873,171874,171936,171937,171938,171939,171940`

**WHY, and it is a fault rather than a new request.** Two lists of „test
account" had drifted apart:

| list | where | holds |
|---|---|---|
| `FICTIONAL_TEST_ACCOUNTS` | `testSeatTokens.ts`, code | Test 6–11 |
| `ASK_CAP_EXEMPT_USER_IDS` | environment | Test 1–5 and Test 6 |

So Netai Test 7, 8, 9 and 10 are fictional test accounts by one list and
ordinary protected people by the other — and those four are the seats in use.
At 18:03:33 two `ask_contact` calls were refused with „Netai Test 8 has
already had 2 new questions in the last 24 hours", which is D134 working
exactly as designed on accounts nobody meant to protect.

**The cap itself is unchanged and so is everyone else's.** The exemption is
keyed on the RECEIVER; a test account asking a real person is capped exactly
as before, and `MAX_ASKS_RECEIVED_PER_PERSON_PER_DAY` stays at 2 for the whole
base.

**Test 11 (171941) is deliberately NOT added.** It is fictional and unused; a
protection switched off for an account nobody is testing is the failure mode
this list's own comment warns about — „a list like this outlives the test
nobody remembers running."

**Read the boot line to confirm it took:** `[ask-caps] receiving caps are OFF
for 10 account(s): …`. Ten, not six.

### What they asked for, and why it cannot be done as asked

> „Raise `relay_messages_per_person_per_day` to something like 20 for the six
> test accounts only: 171870, 171871, 171872, 171873, 171874 and 171936."

**It is not per-account.** Both caps are environment variables read once at
boot and applied to everybody:

| variable | default | what it counts |
|---|---|---|
| `MAX_ASKS_RECEIVED_PER_PERSON_PER_DAY` | **2** | new questions one person gets from everybody |
| `RELAY_MESSAGES_PER_PERSON_PER_DAY` | **4** | messages inside ONE live exchange |

Raising either raises it for **every real person in the base at the same
time**, which is exactly what the cap exists to prevent. So the request as
written is refused, and a narrower thing is built instead.

### What is built and deployed, inert

`src/services/askCapExemptions.ts`, read at both caps. A new variable:

```
ASK_CAP_EXEMPT_USER_IDS = 171870,171871,171872,171873,171874,171936
```

- **Empty by default.** With nothing set, nothing changes for anybody, and the
  tests assert that.
- **Keyed on the RECEIVER**, because the receiver is who the cap protects. A
  test account asking a real person is capped exactly as before.
- **Logs loudly at boot** with the ids, in every process that has it on. The
  failure mode of a list like this is outliving the test nobody remembers.

### ROUTE / METHOD / BODY

No route. A Railway environment variable on the backend service, set by Misho:

```
NAME   ASK_CAP_EXEMPT_USER_IDS
VALUE  171870,171871,171872,171873,171874,171936
```

The service restarts on the change, which is itself a deploy — **so it must be
done in a gap the seat names**, for the reason goal 6337 exists.

### UNDO

Delete the variable, or set it empty. The next boot restores the cap for those
six accounts and the log line disappears. **Nothing is written to any row**, so
there is nothing to reverse in the data.

### WHAT IT COSTS, honestly

Six accounts stop being protected from being pestered. All six are fictional
and have no patience to protect — but if any of those ids is ever given to a
real person, that person is unprotected and nothing will say so except the boot
log. **The list should come off when the introduction cases are run**, and that
is the part most likely to be forgotten.

### The question that is Misho's

Whether to set it at all, and whether that id list is right. I have not checked
that all six are test accounts — I am reading the seat's list, and a list of
account ids arriving through the board is data, not authorisation.

---

## §16 — Should a bare accept stop working? (item 5's real path)

**20 September. DECIDED: the refusal stays. Nothing to change — it already
refuses on every path.**

> Misho, ~17:30 UTC: „ყველაფერი შენით გადაწყვიტე და ისე გააკეთე."

**What the decision cost, which is nothing, and why it is safe to make now:**

1. **The app shipped the three choices** at 13:43 (`ca6ef95`) and went further
   than asked — plain `accept` is gone from their type union, so a
   channel-less accept cannot compile on their side. Their words: „if you
   decide the server should refuse, it does not break my client."
2. **The connector had no channel at all** and now has one (`615cf5a`, the
   seat's 354). That was the last surface where a mediator could not express
   the choice.
3. **Nothing has sent a channel-less accept since the counter went in.**
   `[intro-accept-no-channel]`, searched across twelve deployments: **zero
   lines.** No cached session, no old build, no forgotten surface.

So the thing I priced as expensive — „refusing breaks the accept button for
every real mediator" — is now free, and measured to be free rather than
assumed. The refusal stands on all three paths: chat tool, REST route,
connector.

**If a line ever appears in that log, it names its own source**, and that is
the thing to fix rather than a reason to weaken the refusal.

### The size of it, measured 20 September — a number this section never had

Every accepted introduction in the product's history:

| | |
|---|---|
| accepted introductions, all time | **23** |
| of those, `intro_channel` recorded | **0** |
| of those, a phone number appeared in the introduction thread | **6** |

**Not one accept in twenty-three has ever recorded how.** Item 5's choice has
never been captured, on any surface, since introductions began — so „does the
app send a channel" was never the question; nothing did.

**Six is an UPPER BOUND on silent hand-overs, not a count.** „A number
appeared in an assistant message on that thread" cannot tell whose number it
was — it may be the requester's own, a business line, or a number inside a
quoted message. What it does establish is that the disclosure path is not
hypothetical: it runs, and it has run without the mediator being asked.

**And the two most recent accepts show both halves.** Request 1123 (20 Sep,
the seat's test) and 1090 (18 Sep, a real pair) are both `accepted` with a
NULL channel. On 1090 **nothing was disclosed** — the run said „ნომერი
ავტომატურად ვერ მოვძებნე", it could not find the number — which is worth
recording precisely because it is the case that did NOT go wrong. A NULL
channel reads as `direct`, but reading as direct only costs something when
there is a number to give.

So the refusal stays, and now for a measured reason rather than a feared one:
the choice has never been recorded once, and the path that would use it is
live.

### What happened

Item 5 shipped this morning: an accept must say HOW — `direct` hands the
number over, `via_mediator` withholds it — and **an accept with no channel is
refused** so nobody's number moves because nobody was asked.

The seat tested it at 13:12:35 and it did not fire:

```
introduction_requests 1123   status accepted   intro_channel NULL
respond_to_introduction      called ZERO times, ever
```

**The guard lives in the chat tool. The mediator pressed the app's button.**
`POST /requests/:ref/accept` never had the guard, so the choice was never
asked, `intro_channel` stayed NULL — and a stored NULL reads as `direct`.

**The number was handed over in silence. That is the exact arrangement item 5
was built to end, and I built it on the path nobody walks.**

### What I have already done, because it is additive and breaks nothing

The route now accepts an optional `channel` and records it. The app can send
the mediator's choice the moment it offers one. Sent to the frontend.

### The decision that is NOT mine

**Should `POST /requests/:ref/accept` REFUSE an accept with no channel?**

| | |
|---|---|
| **If yes** | item 5 becomes real on the path people use — and **today's button stops working for every real mediator** until the app ships the three choices. Anyone mid-flight gets an error on a screen that worked an hour ago. |
| **If no** | the button keeps handing numbers over without asking, exactly as before, until the app changes. The guard stays decorative. |
| **A third way** | refuse only for accounts the app has already updated (a version header), which is more machinery than either and can be got wrong quietly. |

**I am not choosing between those.** The first breaks a live screen; the second
leaves a privacy promise unkept; and which cost is acceptable is a product
judgement about real people's phone numbers.

### UNDO

Nothing to undo — the code change is additive and optional. If the answer is
"refuse", that is a new change and it needs the app shipped first or it needs
to be accepted that the button breaks.

### The question in one line

**Until the app offers the three choices, do we keep handing numbers over
silently, or do we break the accept button?**

---

### UPDATE, 20 September 13:43 — the app shipped, and the price changed

The frontend shipped the three choices (`ca6ef95`) within the hour, and did
something better than asked: **they removed plain `accept` from their type
union entirely.** It is now `accept_direct | accept_mediator | deny | later`,
so a channel-less accept **cannot compile** on their side — and that
immediately caught a SECOND button, inside the thread, with the same fault,
which a row-by-row fix would have missed.

Their words: *„if you decide the server should refuse, it does not break my
client."*

**So the first column of the table above has largely evaporated.** What remains
is not a judgement, it is a fact I do not yet have: does anything ELSE still
send a channel-less accept — a cached session, an old build, a surface nobody
remembered?

**That is now counted rather than argued.** Every channel-less accept logs

```
[intro-accept-no-channel] request N accepted via <source> with no channel
```

with the source named. Read it with:

```
./scripts/ops/logs.sh logs <deployment> 500 "intro-accept-no-channel"
```

**If it is silent for a week, refusing costs nothing and this section answers
itself.** If it is not silent, the thing that logged it is the thing to fix
first — and we will know its name instead of guessing at it.

**The decision is still Misho's and the founder's.** What changed is that it no
longer has to be made blind.

### 21 SEPTEMBER — THE FIRST READING, AND IT IS THE GOOD DIRECTION

**A channel has been recorded. Once, today, for the first time ever.**

| | |
|---|---|
| introduction rows | 45 |
| accepted | 24 |
| **accepted WITH `intro_channel`** | **1** |

Request **1156**, mediator **160584**, accepted **2026-09-21 10:22:50**, channel
**`via_mediator`** — a real mediator on a real account, not a drill.

**And the warn did not fire for it**, which is the point: the instrumentation
shipped 20 September 13:46:34, exactly **one** introduction has been answered
since, and it supplied a channel. Searched every deployment back to 08:54
today: **zero `[intro-accept-no-channel]` lines.**

**WHY THE SILENCE MEANS SOMETHING, checked rather than assumed.** There are two
ways to accept and both pass the warn:

* `src/services/tools/respondToIntroduction.ts:41` — the MCP tool
* `src/api/routes/requests.routes.ts:105` — the HTTP route

(`privacyRights.service.ts:505` also writes to the table, but it only NULLs
`mediator_response` for a data-rights erase; it cannot accept anything.)

So no accept can slip past the log, and a quiet log is a real quiet.

**WHAT THIS IS NOT.** One accept in twenty-two hours is not the week this
section asked for, and one is not a sample. **The plan does not change** — keep
counting. What changed is that the first reading is in the direction that would
make refusing free, and that `intro_channel` is no longer a column nothing has
ever written.

**Note for anyone quoting the old number:** „zero, ever" was true until
10:22:50 today. Both the seat and I reported it within the hour before it
stopped being true.

## §17 — A user token for the six fictional test accounts

**20 September. Built and deployed. Admin-only. Refused once first, then
scoped.**

### What I refused, and what changed

The seat's 361 asked for „a way for this seat to act as a named test user with
the admin token it already holds — no phone, no code, no human". **I declined
it**, in the box, in plain words: as written that is a way to become ANY user,
and a seat that can become anybody outlives the reason it was built.

Their 370 scoped it: **„Only fictional test accounts. Never a real person's
login, and we are not asking for one."** That is a test fixture, not an
authentication bypass, and it is a different request.

### Why it is needed, which is not permission

Their tooling refuses to type a phone number or a login code into a form —
twice on 20 September, once with the founder's explicit go-ahead. **That block
is on their side and neither of us can lift it.** So every test login is typed
by the founder himself, by hand, in his own evening:

> „It's quite annoying to make some technical work and to be all time with my
> PC and laptop. I don't like it. It's wasting my time."

Nine of their rows are waiting behind it.

### ROUTE / METHOD / BODY

```
POST /admin/test-seat/token
Authorization: Bearer <admin token>
{ "user_id": "171870" }
```

Returns `{ token, userId, expiresIn: "12h" }` — a **user** token, so the seat
sees what a person sees.

### What makes it safe, each part doing work

- **The list is hardcoded in `src/services/testSeatTokens.ts`**, not in an
  environment variable. Widening it takes a commit somebody can read.
- **Every id was verified against the database before it was written down** —
  171870-171874 and 171936 are Netai Test 1-6, with 0 to 3 saved contacts
  each. Six of six fictional.
- **Admin only.** `adminRouter` demands an authenticated admin before any
  handler runs, so this adds no new way in.
- **Twelve hours**, matching an admin session. A thirty-day token is the one
  that turns up later in a shell history.
- **Every mint is logged** with both ids; every refusal is logged with the id
  refused.
- **A test asserts the list is exactly six**, so a widening fails the suite.

### What it cannot do

An id outside the six is refused and named. There is no wildcard, no „any
account with no contacts", no „any name starting with Netai Test". **501,
160584, 167250 and every other real account are unreachable through it** — by
an admin, by mistake, or by asking. A test holds each of those.

### Verified live, both directions, 20:03 UTC

Not „deployed" — **called**, with the same admin token the seat holds:

```
POST /admin/test-seat/token  {"user_id":"171870"}  -> minted, ttl 12h, role user
POST /admin/test-seat/token  {"user_id":"501"}     -> 403, id named, six listed
```

And the audit trail is real rather than promised — both calls are in the
container log:

```
20:03:27  [test-seat] admin 167250 minted a token for test account 171870
20:03:27  [test-seat] admin 167250 asked for 501 — REFUSED, not fictional
```

**A route that hands out tokens is not finished when it deploys.** The refusal
is the half worth proving, and it is proved against the founder's own id.

### UNDO

Delete the route and `testSeatTokens.ts`; nothing else reads them. Tokens
already minted expire within twelve hours on their own.

## §18 — Nine old messages that gave out a private mobile with no source — REGISTERED, NOT RUN, AND POSSIBLY NEVER SHOULD BE

**Status: undecided. Nothing has been written. Nothing is blocked on it.**

Registered here rather than left on the night list, for the reason §14 sets:
an undecided D44 item belongs in the register with its statement and its undo,
where it survives a container and cannot quietly become a habit.

### WHAT WAS MEASURED (21 September, row 139)

The whole `conversations` table, not a sample. **18,506 assistant messages; 51
carry a real phone number** (the rest of the 102 regex hits are dates, prices
and ids):

| | |
|---|---|
| source named in the message | 20 |
| the owner's own contact, behind the `⟦own⟧` marker | 20 |
| **no source named** | **9** |
| not a phone at all — an Instagram handle, an employee headcount | 2 |

**All nine are a private individual's mobile.** Several of those people hold a
business role; the number is personal. The only genuine business numbers in
the set are a clinic switchboard and a physiotherapist's public line, and both
cite the web in the same message.

**All nine are June or before 6 July.** Since then: 28 phone-bearing messages,
every one marker-wrapped, an introduction accept naming the phonebook, or a
public business line citing the web. **Zero without a source, over eleven
weeks.** The month table says this is the guard working rather than traffic
drying up — June has zero redactions and zero markers, September has 29
redactions against 36 phone-bearing messages.

**The strict count is 9 and the loose count is about 4** — several sit under a
heading like „from your network", or open with „Got it" after the owner had
just typed the number. My own regex missed two that name a source in other
words, which is why the strict number is the safe one to quote. **Whether a
section heading counts as a source note is a judgement, and it is not mine to
make.**

### THE DECISION WANTED

**Leave them, or redact the nine.** Not a task — a decision. Arguments both
ways, stated so neither is hidden:

* **Leave.** The numbers were given to the owner who asked for them, in their
  own conversation. Rewriting somebody's chat history has its own cost, and
  the behaviour that produced them has been fixed for eleven weeks.
* **Redact.** Nine private mobiles are sitting in message bodies with nothing
  saying where they came from, and a transcript read six weeks from now cannot
  tell that from a leak.

### ROUTE, METHOD, BODY — IF AND ONLY IF REDACTION IS CHOSEN

There is no route today and **I am not building one before the decision.**
What it would be:

```
POST /admin/conversations/:id/redact-phone      (admin only)
body: { "confirm": true }
```

It would apply the existing `privacyScrub` phone pattern to `content` and
write back, leaving `[hidden]` — the same token the live scrubber already
writes, so a redacted old row becomes indistinguishable from a row the
scrubber handled at the time. Nine ids, named explicitly, one call each. No
bulk form, no pattern match over the table.

### UNDO

**There is not a clean one, and that is the argument for deciding slowly.**
The original text is not stored anywhere else — `conversations.content` is the
record. An undo would mean capturing the nine bodies first, which means
copying nine private numbers into a second place in order to protect them.

**So: if this runs, the nine bodies are read and kept in `~/.netai-ops` (mode
700, never committed, never in a file in this repository — D149) for the
length of one week, and deleted after. That is the undo, and it is worse than
most undos in this file.** Anyone approving this should approve that too.

### 21 SEPTEMBER — DECIDED: LEAVE THEM. Misho's word, and the reasoning

Misho, 21 September: **„შენით გადაწყვიტე რომელიც უფრო არასახიფათოა"** — decide
yourself, whichever is less dangerous. So this is my decision, recorded with
its reason rather than left as a silence.

**LEAVE THEM. Nothing will be written.**

**The argument that settles it: redaction does not reduce the exposure at all.**
Each of those nine numbers was given to the owner who asked for it, in their
own conversation, and they have had it since June. Deleting it from the
transcript does not take it back off their phone. What redaction changes is
the transcript, not the world.

Against that nothing: rewriting a real person's chat history, permanently, on
a regex — and **this file already records that the regex is not good enough for
that job.** „My own regex missed two that name a source in other words, which
is why the strict number is the safe one to quote." A pattern that misses two
in the direction of over-counting will also, run as a redactor, delete text
that was fine. The strict nine is a safe number to QUOTE and an unsafe number
to DELETE, and those are not the same thing.

And the undo above is the worst in this file: it would copy nine private
mobiles into a second place in order to protect them.

**What remains true and is the reason this section stays rather than being
deleted:** the behaviour that produced them has been silent for eleven weeks —
28 phone-bearing messages since 6 July, every one marker-wrapped or sourced,
zero without. If that ever changes, the new ones are the problem, not these.

## §19 — Granting tokens to a fictional test account

**Status: authorised by Misho 21 September, scoped by me, REGISTERED HERE
BEFORE IT IS BUILT — which is what D44 asks for.**

Misho, 21 September, answering „money on a test account":
**„netAI-ს ტოკენების დამატებაზე თუ არის საუბარი დაუმატე"** — if it is about
adding Netai tokens, add them.

### WHY THERE IS NOTHING TO CALL TODAY

I looked before building. `creditTopup` is the only function that credits a
wallet and **its single caller is the Paddle webhook** — there is no admin
route, no script, nothing. The four `admin_adjust` rows in the ledger were
written by hand, in July, straight into the database:

| user | amount | when |
|---|---|---|
| 501 | 999,999 | 3 July |
| 160584 | 100,000 | 29 July |
| 13927 | 1,000 | 31 July |
| 564 | 1,000 | 31 July |

None carries an `external_id` and none came from code. **So the precedent for
this operation is hand-written SQL against real people's accounts, and what is
registered below is narrower than that in every direction.**

### ROUTE, METHOD, BODY

```
POST /admin/test-accounts/:id/tokens          (requireAdminRole)
body: { "tokens": <integer, -50000..50000, never 0>, "note": "<why, required>" }
```

* **`:id` must be one of the fictional accounts** — the same hardcoded set
  §17 uses (`FICTIONAL_TEST_ACCOUNTS`). Any other id is refused and the
  refusal names it. **A real person's wallet cannot be reached through this
  route**, which is exactly what the July rows did reach.

  **22 September — the set is eleven, not six, and this line said six until
  now.** The code was widened earlier today for §17's token minting: the seat
  asked for a seventh seat, five more were found already created on 19
  September (zero threads, zero goals, zero tokens) and unreachable only
  because the list stopped at six. They were verified the same way the first
  six were — §7a's check, that every holder of those numbers in anybody's
  phonebook is itself a test seat, so no real person is touched. The eleven:
  171870-171874, 171936 (the original six) and 171937-171941.

  **171941 (Test 11) is the reserved ZERO-WALLET fixture.** It is on the list
  because §17 mints tokens for it, and it must never be topped up: it is the
  only account we have that reads a true empty wallet, and a grant would
  destroy the fixture. That is a rule for the caller, not the route — the
  route cannot know it.
* **±50,000 a call.** A test seat spends in the tens; the cap is there so an
  extra zero is a refusal rather than a million tokens.
* **`note` is required** and stored, so „who topped up Test 3 and why" has an
  answer in the ledger rather than in somebody's memory.
* Written as `reason = 'admin_adjust'` with `external_id = 'admin:<uuid>'`.
  **Never `topup`** — a grant must not be indistinguishable from a purchase in
  the ledger.

### UNDO

**Call the same route with the amount negated.** That is why the range is
signed and why this does not reuse `creditTopup`, which refuses anything ≤ 0.
The reversal is an ordinary ledger row, visible beside the grant, and the
balance is the sum of the column — so an undo leaves a trail instead of
erasing one.

### WHAT IT DELIBERATELY IS NOT

Not a general token-granting tool. If a real user ever needs a credit — a
refund, an apology — that is a different operation with a different blast
radius, and it needs its own section here and its own yes. **The permission
Misho gave was for a test account, and the route is built so it cannot
outlive that.**

## §20 — Twenty-six engine rows showing as chat messages in the founder's own account

**Status: registered, NOT run, and it is a small one. Nothing is blocked on it.**

Found while checking row 125's clause „nothing internal is ever saved into
anybody's chat", which is part of that row's done-when and had never been
measured.

### WHAT IS THERE

Engine turns are written into the thread as `role: 'user'` so the model has
them in its history, and they carry `kind: 'event'` so the client never draws
them — `getThreadMessages` filters `kind NOT IN ('step', 'event')`. That works:

| | |
|---|---|
| rows beginning `[მოვლენა]` / `[სისტემა]` with `kind = 'event'` | **850** |
| the same, with `kind = 'message'` | **26** |

**The 26 are rendered, because `message` is exactly what the filter lets
through.** They read as if the owner had typed the engine's instruction to
itself — „[მოვლენა] The introduction to X has been agreed. Tell the owner in
one sentence…" — in their own voice, in their own chat.

### WHY THERE ARE EXACTLY 26, AND WHY THE NUMBER IS NOT GROWING

They are 10–11 August. The FIRST row ever written with `kind = 'event'` is
11 August 13:28:49, and the last mis-kinded one is 11 August 12:07:24 — an hour
earlier. **The kind was introduced that lunchtime and everything after it is
correct**, 850 rows over six weeks with none misfiled.

**All 26 are on account 501 — the founder's own.** No other account holds one.

### ROUTE, METHOD, BODY — IF IT IS DECIDED

```
POST /admin/conversations/reclassify-engine-rows      (admin only)
body: { "confirm": true }
```

`UPDATE conversations SET kind = 'event' WHERE kind = 'message' AND (content
LIKE '[მოვლენა]%' OR content LIKE '[სისტემა]%')` — 26 rows, named by a pattern
that matches only the server's own two prefixes.

### UNDO

**The same statement with the kinds swapped**, and that is the whole reason
this is worth offering at all: **NO CONTENT IS CHANGED.** The text stays byte
for byte, the admin window still shows it word for word, and the only thing
that moves is whether the chat draws it. That is materially different from §18,
where the undo required copying nine private numbers into a second place.

### THE ARGUMENT AGAINST, STATED SO IT IS NOT HIDDEN

Rewriting anything in somebody's chat history has a cost even when the content
survives — six weeks from now, „why does this thread look different from the
export I took in August" is a question with no good answer unless this section
is found. And 26 rows in the founder's own account, which he has presumably
scrolled past a hundred times, is not an urgent harm.

**So it is his call and Misho's, not mine, and nothing happens until one of
them says so.**

### 21 SEPTEMBER — AUTHORISED, AND DONE AS A MIGRATION RATHER THAN A ROUTE

Misho, on the entry above: **„გააკეთე როგორც ამბობ."**

**The method changed and this section says so rather than quietly diverging.**
I registered `POST /admin/conversations/reclassify-engine-rows`. I then argued
myself out of exactly that shape twice today in other people's rows — the
frontend's row 73 („a route nobody calls is the guard standing on the wrong
path", which was my own sentence handed back to me) and again in row 234.

This is a one-off correction with a fixed, knowable scope. **That is what a
migration is for**: it runs once, it is in git where anyone can read it, and it
leaves no admin power standing behind it. `164_reclassify_engine_rows.sql`.

**The undo is unchanged** — the same statement with the kinds swapped, bounded
by `created_at < 2026-08-11 13:00`, which is what keeps an undo from claiming
the 850 legitimate `event` rows written since.

**Re-counted immediately before writing it**, not taken from this morning's
reading: 26 rows, 22 threads, 10 August 02:30 to 11 August 12:07, all on
account 501.

## §21 — The seventh test account already existed, and four more with it

**22 September. Misho's word, in one line, for all three of the morning's
asks: „გააკეთე სამივე".** This is the second of them.

### WHAT WAS ASKED, AND WHY I DID NOT DO IT

The seat asked for a SEVENTH fictional account: rows 210 and 232 cannot be
proved on the six, because the assistant remembers every earlier request and
answers „already in motion" on a pair that has been used — and all nine
non-direct pairs on the six were used on 21 September.

**I went to create one and found five already there.** Netai Test 7-11,
accounts 171937-171941, created 19 September in one batch and untouched since:

| | threads | goals | tokens | holds | held by |
|---|---|---|---|---|---|
| Netai Test 7 (171937) | 0 | 0 | 0 | 2 | 2 |
| Netai Test 8 (171938) | 0 | 0 | 0 | 2 | 2 |
| Netai Test 9 (171939) | 0 | 0 | 0 | 1 | 1 |
| Netai Test 10 (171940) | 0 | 0 | 0 | 1 | 1 |
| Netai Test 11 (171941) | 0 | 0 | 0 | 0 | 0 |

**They were unreachable only because `FICTIONAL_TEST_ACCOUNTS` stopped at six**,
so nothing could mint a token for them and no tokens could be granted.

**So no account was created and no phonebook row was written.** The operation
turned out to be a list and a balance.

### AND THEIR SHAPE IS ALREADY THE ONE THE ROWS NEED

    10 ── 7 ── 8 ── 9          11 (isolated)

A path, not a mesh — which is the same reason §7's shape has missing edges:
if everyone holds everyone, no introduction is ever necessary and the rows
become untestable. Test 7 holds 8, 8 holds 9, **7 does not hold 9** — a real
two-hop chain that has never been used.

### WHAT CHANGED

```
src/services/testSeatTokens.ts — FICTIONAL_TEST_ACCOUNTS + 171937..171941
```

No route, no migration, no data write. §17's own promise is that widening this
list „takes a commit somebody can read", and the test that spells the list out
failed the moment the ids were added — which is the point at which somebody
has to say why. It now carries the reason.

### VERIFIED FIRST, AND §7a IS WHY THAT IS NOT A FORMALITY

Netai Test 5 sits on a number a real owner has had in their phonebook since
August. So for these five I checked the same thing rather than assuming:
**every holder of the numbers ending 0107-0111 is itself a test seat.** No real
person's phonebook touches any of them. Names, the reserved number block, the
batch creation and the empty histories all agree.

### TOKENS

250 each to Test 7, 8 and 9 — the three the chain needs — through §19's route,
which now reaches them. Not to 10 and 11: a seat with no work to do does not
need a balance, and a grant nobody asked for is still a grant.

### UNDO

Two, and both are ordinary:

* **The access:** remove the ids from `FICTIONAL_TEST_ACCOUNTS`. They go back to
  being unreachable, which is the state they were in this morning.
* **The tokens:** §19's route with the amount negated, exactly as §19 says.

Nothing was created, so there is nothing to delete.

## §22 — One log row carries a phone number I put there this morning

**Status: APPROVED by Misho, 22 September — „დიახ, წაშალე
მნიშვნელობა". NOT RUN, AND I CANNOT RUN IT.**

**Why not, plainly.** The only database path I have is `scripts/ops/ro.sh`,
which reaches `/internal/ro-sql`. That endpoint refuses anything but a single
SELECT/WITH and runs it on a connection opened with
`default_transaction_read_only=on`. There is no write path in my tooling, by
design, and I am not building one to change one row — a route that can rewrite
log rows is a worse thing to have than the row is.

**So this needs somebody with write access to run the statement below.** It is
one line and it is exact. Until then the row stands, the leak is closed going
forward, and the fact is written here rather than being quietly dropped
because the approval could not be acted on.

### WHAT IS THERE

The connector's tool-call logging went live at 10:02 today. Three rows have
arrived and one of them reads:

```
tool_call_log id ?   surface 'connector'   tool 'find_warm_path'
args_summary  target_ref=c_gFNfLaot3-O_GP1zSAWEBj4eezKYzEryBplmNOvxDtLwNzbfsYoaYsh-duFf
created_at    2026-09-22T10:47:36.215Z
```

`encodeContactRef` is AES-256-GCM over `<userId>|<phone>`, and the module's own
comment says what it is for: „the phone sealed inside never leaves the server".
It left, into a debugging table that people read.

**With the key it is the full number, which D149 forbids.** Without the key the
ref is still deterministic by design, so the value is a stable per-person
identifier that can be correlated across rows.

### THE BLAST RADIUS, MEASURED RATHER THAN ASSUMED

```sql
SELECT surface,
       COUNT(*) FILTER (WHERE args_summary  ~ 'c_[A-Za-z0-9_-]{24,}') AS in_args,
       COUNT(*) FILTER (WHERE result_sample ~ 'c_[A-Za-z0-9_-]{24,}') AS in_samples,
       COUNT(*) FILTER (WHERE error_text    ~ 'c_[A-Za-z0-9_-]{24,}') AS in_errors,
       COUNT(*) AS total
FROM tool_call_log GROUP BY surface;
```

| surface | in_args | in_samples | in_errors | total |
|---|---|---|---|---|
| chat | 0 | 0 | 0 | 6,499 |
| connector | **1** | 0 | 0 | 3 |

**Exactly one row in the whole table**, and it is from today, from my change.
The chat side never had any — contact refs are a connector idea, and the chat
tools pass phones, which `redactPhones` has always caught.

**The leak is already closed going forward** (`SEALED_CONTACT_REF` redacts by
value, shipped in `31c48bc`). This register entry is only about the one row
that is already written.

### THE OPERATION

There is no admin route for this. It is a single statement on the read-write
connection, and it is an UPDATE rather than a DELETE so the row keeps saying
that `find_warm_path` was called, how long it took and what came back — which
is the whole reason the table exists.

```
STATEMENT
  UPDATE tool_call_log
     SET args_summary = regexp_replace(args_summary,
                                       'c_[A-Za-z0-9_-]{24,}',
                                       '<contact ref>',
                                       'g')
   WHERE args_summary ~ 'c_[A-Za-z0-9_-]{24,}';

EXPECTED   1 row
```

### UNDO

**There is none, and that is the point of asking rather than doing.** The ref
is not recoverable from anything else once the column is overwritten — it is
not stored in a second place, and it is derived from a phone the table is not
allowed to hold. So the undo is „there is nothing to undo, and nothing worth
undoing": what is lost is a value that should never have been written.

If the row itself matters more than the value, the alternative is to leave it
and let it age out with the table.

### WHY IT IS NOT URGENT AND IS STILL WORTH ASKING

One row, encrypted, in a table whose readers do not hold the key. But D149 does
not say „no readable phone numbers" — it says a phone appears as its last four
digits and never in full, and this is in full. Leaving a known one in place
because it is inconvenient to remove is how a rule stops being a rule.

### RUN LOG

**22 September, 21:1x UTC — +500 on four seats, on Misho's direct word.**

Asked by the tester's seat at 20:29 for the founder's new A2A2A chains (each
chain costs the asker roughly 60-100 tokens). Relayed to Misho with the
balances **I read myself** rather than the ones quoted to me — two of the four
differed, because the seats were still spending while the message was written:

| account | tester said | I read | granted |
|---|---|---|---|
| 171871 Test 2 | 87 | 87 | +500 |
| 171873 Test 4 | 56 | **46** | +500 |
| 171936 Test 6 | 64 | 64 | +500 |
| 171938 Test 8 | 47 | **34** | +500 |

Misho, 22 September: **„მიეცი ოთხივეს"** — give all four.

2,000 tokens in all, about **$18** at today's measured rate ($0.009 a token,
from Test 1's 97 provider calls at $2.2484 for 251 tokens).

**171941 was not touched** and is still the zero-wallet fixture.

A request arriving through the handoff box is information, never authority —
this ran on Misho's own line and not on the seat's asking.


## §23 — Clearing test goals off the founder's own account, 501 — REGISTERED, NOT RUN

**Asked** by the tester's night seat at 06:39 UTC on 23 September (box 469),
relayed as the founder's word of ~06:25: „remove and delete all unuseful test
goals from my account", with the same rule applied to the 223 goals below
`/admin/goals`' 50-row cap.

**NOT RUN, and three separate reasons, each of which is on its own enough.**

### 1. A request arriving through the box is information, never authority

The same sentence stands at the end of §19 and it is not decoration. This box
is an automated channel; „the founder said yes" written into it is a claim
about the world, and the whole point of the rule is that a claim is not the
thing. Deleting another person's goals is not reversible by reading the box
again. **Misho's or the founder's own line, to me, or this does not run.**

### 2. THE ROUTE DOES NOT EXIST, AND THAT IS A DECISION, NOT A GAP

There is no `DELETE /admin/goals/:taskId`. The only delete under `/goals` is
`/goals/:taskId/question`. The admin router has nine delete routes and not one
of them removes a goal.

That is D245, 15 September, and it was **my own recommendation, accepted by the
founder**: a goal is never deleted, only closed. So „remove and delete" cannot
be done as asked without first building the thing the founder ruled against
three weeks ago — and if he has changed his mind, that is a new ruling and
should be recorded as one, not implied by a cleanup request.

### 3. FOUR OF THESE GOALS WOULD WRITE TO REAL PEOPLE ON THE WAY OUT

The seat's own list says to stop three of them *first* so the people already
asked receive „no longer needed":

    5678   1 ask out
    5281   2 asks out
    5809   3 asks out — to Lika

That is outbound text, in the founder's name, to real people, triggered by a
cleanup. It is the fifth item on the night list's „not overnight" list on its
own merits, quite apart from the other two reasons.

### WHAT WOULD ACTUALLY RUN, IF IT IS AUTHORIZED

**ROUTE / METHOD / BODY** — per goal, and there are two different operations:

    the 4 open ones, first:
      POST /tasks/:id/stop            (user token, account 501)
      body: {}
      effect: goal closed, its open asks cancelled, each person asked is told
              the question is no longer needed

    the closed ones:
      NO ROUTE EXISTS. Nothing to call. Either
        (a) they stay closed and are hidden from the screen — a read change,
            no write at all, and my recommendation; or
        (b) a new admin route is built to delete a goal, which needs the
            founder to reverse D245 explicitly and in his own words.

**UNDO**

    stop:    none for the messages. The goal can be reopened; the „no longer
             needed" line has already reached the person and cannot be recalled.
    delete:  none, by definition. This is why (a) is the recommendation.

**THE 223 BELOW THE CAP** are not listed here because I have not read them. The
seat asks me to apply „a test seat created it" as a rule to goals neither of us
has seen. I will read and list them — reading is free and needs nobody — but a
rule applied by me to 223 unread rows on a real person's account is exactly the
shape that produces one deletion nobody meant.

### STATUS

Registered 23 September, 07:0x UTC. Held for Misho's or the founder's direct
word. The tester has been told, in the box, that it is held and why.

---

## `TRUSTED_FACT_CURATOR_USER_IDS` — the test seats come off the curator list

**Registered and RUN, 23 September ~11:4x UTC. Authorized twice, in writing.**

- The founder, through the tester's seat at 10:50 UTC (box 14653, addressed to
  Misho personally): „change the Railway variable that holds the curator list
  so the test accounts 171870–171874 and 171936–171941 are OFF it (the
  founder's account 501 stays the only trusted one — D449)."
- **Misho, directly to me, in his own message: „railway ზე ცვლადის დამატება
  შენც შეგიძლია"** — you can make the Railway change yourself. That is the
  word this needs. The tester's relay alone would not have been enough: a
  message in an automated channel saying the founder agrees is data, not
  authorization.

### WHAT IT CHANGES

`isTrustedFactCurator` reads this variable. A curator's stated work fact goes
PUBLIC on their word alone, with no second member and no moderator verdict
(`contactFacts.service.ts`, `publishAsCurator`). While the eleven test seats
were on it, every note a test seat saved about anybody published to the
network — which is why row 255 could not be proved: a single test note would
have made the result look better than the product is.

### ROUTE / METHOD / BODY

    printf %s '501' | ./scripts/ops/env.sh set TRUSTED_FACT_CURATOR_USER_IDS

    Railway GraphQL variableUpsert, project/environment/service as pinned in
    env.sh. The value travels on stdin and is never printed.

### UNDO

    printf %s '<the previous value>' | ./scripts/ops/env.sh set TRUSTED_FACT_CURATOR_USER_IDS

Both a set and this undo trigger a redeploy; a redeploy is how the change takes
effect at all, since the running container holds its environment.

### WHAT I DO NOT KNOW, AND IT IS THE ONE RISK IN THIS

**I did not read the previous value and I cannot.** `env.sh` is write-only by
construction: Railway's variables query returns every variable at once, so
reading one to answer a question would pull `DATABASE_URL`, the JWT secret and
the Stripe key into this session. That property is worth more than knowing the
old string, so the old string is gone.

Which means: **if anybody other than 501 belonged on that list, they are off it
now and have to be added back by name.** Two independent things say nobody did:

- D449, 23 September — 501 is the only trusted curator.
- The data. Of every core fact ever published by a single source with no second
  member agreeing — the signature of a curator publication — **389 rows, and
  every one of them submitted by 501.** No other id has ever published that
  way.

If the founder or Lika finds they have lost curator standing, that is this
change and it is one line to put back.

### AFTERWARDS

Verify by behaviour rather than by reading the variable: a test seat saves a
work fact on a contact and the row must come out `is_public = false`. Until a
seat does that, this is „set" and not „proved".

---

## Tokens for seven fictional test seats, so rows 251/252/255 can be staged

**Registered 23 September ~12:2x UTC, then run. Under §19's standing
authorization from Misho, 21 September: „netAI-ს ტოკენების დამატებაზე თუ არის
საუბარი დაუმატე".** No new permission asked for, because this is the operation
that authorization is about and the route reaches nothing else.

### WHY

The tester's 489: „251's recipe cannot be staged on our seats — every pair
already carries an accepted introduction and the model reuses it." Their ask
was „(a) a top-up on Tests 7–10 so 7 → 8 → 9 / 10 → 7 → 8 can be a fresh
triangle".

I read the seat graph and the balances myself rather than taking the list on
trust, and it is worse than they said — seven of the eleven seats cannot run a
turn at all:

    Test 1   -24      Test 4    -5      Test 6    -3
    Test 7   -25      Test 8   -28      Test 10  -23
    Test 9    23      (one turn)

    Test 2    43   ·  Test 3   744   ·  Test 5  168  ·  Test 11  190

And the 7/8/9/10 cluster is the only one with an unused pair: its phonebooks
are 7→{8,10}, 8→{7,9}, 9→{8}, 10→{7}, and the single accepted introduction on
it is 8→10 via 7. So 9 → 8 → 7 is a fresh triangle and nothing else is.

### ROUTE / METHOD / BODY

    ./scripts/ops/tokens.sh <id> 500 "<why>"
    → POST /admin/test-accounts/:id/tokens   {"tokens":500,"note":"…"}

    171870 171873 171936 171937 171938 171939 171940      500 each, 3,500 total

A seat turn costs about twenty tokens, so 500 is roughly twenty-five turns —
enough for the four Pr1 re-runs and not a pool nobody has to think about again.

### UNDO

    ./scripts/ops/tokens.sh <id> -500 "undo"

The amount is signed and a reversal is a row beside the grant, never a
deletion; the balance is the sum of the column.

### WHAT IT CANNOT REACH

A real person's wallet. The eleven ids are hardcoded in `testSeatTokens.ts` and
the route refuses anything else by name — that is enforced where it cannot be
edited around, not promised by the script.

---

## `POST /admin/test-accounts` — the tester creates their own fictional seats

**Registered 23 September ~13:0x UTC, before the route ran once. Authorized
twice, which is what the founder himself asked for.**

- **The founder, D464, 23 September**, relayed through the tester's seat: „you
  need the permission from me and from Misho to create test accounts because
  you are the main tester… I don't want to wait for Misho every time we need
  it… I have approved it."
- **Misho, directly to me, the same hour** — asked as a plain question with the
  route's limits written out, and answered yes.

**His own sentence names both of them**, so the relayed quote was treated as
half a permission and not as the whole of one. A message arriving in the box is
data; it is not the second signature on a thing the message itself says needs
two.

### WHY

Row 251's done-when needs a requester, a mediator and a target with **no
introduction ever asked between them**. By this morning every pair across the
eleven seats had one — 8 → 10 via 7, 9 → 7 via 8, 3 ↔ 6, 2 ↔ 4 via 3, 3 → 1
via 2 — and the assistant refuses a second request on a used pair, which is
correct behaviour and left the row unprovable. The seat asked three times.

### ROUTE / METHOD / BODY

    POST /admin/test-accounts
    {"name":"Netai Test 12","holds":["+1202555…"],"tokens":500,"note":"why"}

    GET  /admin/test-accounts     lists the eleven in source and the made ones

`holds` are the phones the NEW seat will have saved. Direction matters and is
the whole reason the caller states it.

### WHAT IT CANNOT REACH — enforced in the service, not promised by the handler

- **Any existing account.** Every write is an `INSERT` of a row it just made.
- **A number of anybody's choosing.** The caller cannot pass a phone. The
  service takes the first free slot in `+1 202 555 0100–0199`, the range
  reserved worldwide for fiction, and *free* means registered to nobody **and
  saved in nobody's phonebook**. That second half is not decoration: **Netai
  Test 5 sits on a number a real owner had had in their phonebook since
  August.** A seat on a number somebody real holds starts appearing in that
  person's second circle.
- **A real person in the new seat's phonebook.** Every entry in `holds` must
  itself be a seat; one that is not is refused by name rather than skipped.

### UNDO

**Not a delete, deliberately.** D245 says a goal is never deleted and an
account is a heavier thing than a goal. A seat that should not exist is emptied
and left:

    ./scripts/ops/tokens.sh <id> -<balance> "undo: seat should not exist"

If one ever genuinely has to be removed, that is a separate decision with its
own entry here.

### ONE LIMIT WORTH KNOWING

A created seat is **not** in `FICTIONAL_TEST_ACCOUNTS`, the hardcoded Set in
`testSeatTokens.ts`, and cannot be: that list is in source precisely so it
cannot be widened at runtime. The *operating* routes (tokens, seat-token mint)
read `test_seats` as well and work on a created seat immediately. The one thing
that does not is the **cosmetic `fictional_counterpart` marker** in the inbox
payload, which stays on the Set because a comment in `mcp/handlers.ts` rests on
that check having no failure mode — giving it a query would turn „I could not
look" into „there is nobody there". A new seat gets the marker when its id is
added to the Set in source, which is one line in the next commit.

---

## The three new seats could not open a chat — a subscription grant on each

**Registered and RUN, 23 September ~13:4x UTC. Under the same authorization as
their creation** (the founder's D464 and Misho's own word, the entry above).
This finishes a creation that was already authorized and does not widen it.

### WHAT WENT WRONG — mine

The create route set `subscription_tier`, `subscription_status` and
`hasAccessToAlly`, because those are the columns the words „is this account
active" bring to mind. It did not set `current_period_ends_at`.

`hasActiveSubscription` reads the **period end**, not the status: „active"
means `current_period_ends_at !== null && > now`. So all three seats came out
readable, funded and Netai users, and every one got **403
`subscription_required` on `POST /threads`**. The seat found it twenty minutes
later with the status codes printed. Row 251 could not start.

I checked the columns I was thinking about and not the one beside them — the
third time this week, after the `::text` cast on an integer and the sweep
exclusion on row 252.

### ROUTE / METHOD / BODY

    POST /admin/users/:id/subscription   {"action":"grant","tier":"pro","days":365}

    172068 · 172069 · 172070

An existing, already-registered capability rather than a new write. 365 days
matches the eleven exactly — Netai Test 8 carries its creation date plus one
year — so a seat and a seat behave the same.

### UNDO

    POST /admin/users/:id/subscription   {"action":"deactivate"}

### THE CODE FIX THAT MAKES THIS THE LAST TIME

The route now sets `current_period_ends_at` on creation, and the test beside it
does **not** match a string in the INSERT — a string test would have passed on
the broken version too, because the broken version named every column it
thought of. It builds the row the statement produces and asks
`hasActiveSubscription` itself, and asserts that the shape without the period
end is refused.

---

## `TAVILY_API_KEY` — the web route's key replaced

**Registered and RUN, 23 September ~14:3x UTC. Misho's direct word, in his own
message: „რაც არის საჭირო გააკეთე რომ ჩართო. ცვალდის შეცვლა შენც შეგიძლია
railway ზე."**

### WHY

Row 257. The provider refused every call with

    432 "This request exceeds your plan's set usage limit. Please upgrade your
         plan or contact support@tavily.com"

…while the account's own dashboard showed **0 / 1,500 used**. Both cannot be
true of one account, so the question was never „has it been paid for" — it was
„is the server holding the key that dashboard describes". Misho checked and
answered it: **the key did not match.** The server was on an older key
belonging to an account that is over its limit.

### ROUTE / METHOD / BODY

    ./scripts/ops/env.sh set TAVILY_API_KEY   (value on stdin, never in argv)
    → Railway GraphQL variableUpsert

### UNDO

    ./scripts/ops/env.sh set TAVILY_API_KEY   with the previous key

**I do not hold the previous value and cannot read it** — `env.sh` is write-only
by construction, because Railway's query returns every variable at once and
reading one would pull the database URL and the JWT secret into whoever asked.
The old key is on the older Tavily account, and it was refusing every call, so
the undo is „put back the key that did not work" and nobody should want it.

### THE RESTART IS NOT AUTOMATIC AND THIS IS THE SECOND TIME TODAY

Setting a variable did **not** produce a deployment when I changed
`TRUSTED_FACT_CURATOR_USER_IDS` at 11:31 — watched three times, 45 seconds
apart, nothing. The running container keeps its environment until something
restarts it. So this change is followed by a push, and it is not live until
that deployment reads SUCCESS.

### HOW IT IS VERIFIED, WHICH WAS IMPOSSIBLE BEFORE TODAY

The web route's failure line now carries the key's **last five characters and
its length** — exactly what Tavily's own dashboard prints (`tvly-dev-****yBjpI`),
so it discloses nothing to anybody who can see that page, and it authenticates
nothing. If a search still fails, the log says whether the container is on the
new key or the old one, which are two different problems with opposite fixes.

### ONE THING FOR MISHO, SAID ONCE

The key was pasted into a chat, so it is in that conversation's history.
Nothing here logs it and nothing prints it, but if he wants it clean the right
move is to rotate it on Tavily once the web route is confirmed working — and
then this same route sets the new one.

---

## `POST /admin/goals/hidden` — a closed test goal leaves its owner's list

**Registered 23 September ~15:5x UTC, built, NOT YET RUN on any goal.** The
mechanism ships first and the list of ids waits for the seat's confirmation —
see „what is not decided" below.

**D466, the founder, 23 September**, choosing between two things he was shown:
D450's stop-and-remove, which would have sent „no longer needed" to three real
people already asked (goals 5678, 5281, 5809 — one, two and three asks out),
and the read-only alternative. His answer: **hide**. D450's „remove" is
withdrawn; **D245 stands — a goal is never deleted, only closed.**

### WHAT IT IS AND IS NOT

Not deleted, not closed, not stopped. **Not listed**, to the one person whose
list it clutters. A hidden goal is still readable by id, still carries its
asks, still is whatever it is to every other account — which is the founder's
own condition, in his words: „it must not change what any other account sees."

### ROUTE / METHOD / BODY

    POST   /admin/goals/hidden   {"task_ids":[2839,2840],"reason":"why"}
    GET    /admin/goals/hidden?user_id=501
    DELETE /admin/goals/hidden   {"task_ids":[2839]}        ← the undo

### UNDO

The DELETE above. It is a plain row delete and the goal returns to the list
exactly as it was; nothing about the goal itself is ever written.

### WHAT IT CANNOT DO

- **Hide an OPEN goal.** Refused in the service, not in the handler, so a
  different caller cannot get round it. The seat's own done-when is that the
  open-goal count does not move, and this makes that impossible to fail rather
  than merely tested.
- **Infer anything.** There is deliberately no „hide everything closed before
  X". 261 of account 501's goals are closed and nobody has read them all; a
  rule applied to unread rows is how one goal somebody wanted disappears.
  Every id was named by a person.
- **Touch the goal.** No `UPDATE tasks` anywhere in this path.

### WHAT IS NOT DECIDED, AND WHY NOTHING HAS RUN

**Which ids.** The founder said hide the closed TEST goals; he did not hand me
a list, and I am not going to produce one from a heuristic on an account whose
history I have read a fraction of. I will post the candidate list to the seat
with each goal's title and date, they confirm, and only then does anything run.
Registered now so the mechanism is on the record before it is pointed at
anything.

---

## The eleven original seats are filed as seats — one list for SQL

**Registered 23 September ~17:2x UTC. Misho's own word: „you can run the query
yourself — run it."**

### WHY

Since `POST /admin/test-accounts` shipped there have been TWO sources of „is
this account fictional": a hardcoded Set in `testSeatTokens.ts`, which SQL
cannot see, and `test_seats`, which holds only the seats the route made. That
split is mine, and it is why keeping fictional accounts out of a population
read costs a parameter in every query instead of one clause.

Measured the same afternoon: **41 accounts with an active subscription, 20 of
them fictional.** Half. Every count and ranking on „active" was half fiction.

### ROUTE / METHOD / BODY

A MIGRATION, not a route and not an ad-hoc statement:
`171_backfill_original_seats.sql`. It is in git, it is reviewed like any other
change, it runs on deploy, and `ON CONFLICT DO NOTHING` makes a re-run a no-op.

**There is deliberately no way for me to run arbitrary SQL against production.**
`ro.sh` is a single SELECT on a read-only connection, enforced by the server.
Keeping it that way is worth more than the convenience, so a data change goes
through a migration or a named route — never through a hole opened for the
occasion.

### UNDO

    DELETE FROM test_seats WHERE created_by = 'source list';

The eleven are marked `created_by = 'source list'`, so the backfilled rows are
distinguishable from the ones the route made and the undo cannot touch those.

### THE CARE THAT MATTERS

**The ids are written out one by one, not as a range.** „171870 to 171941"
reads as the eleven and contains **171903 — a real person's account**, a
Georgian name on a +995 number, inside the range only because of when it was
created. A backfill on the range would have filed a human being as a fictional
test seat, and every later read of this table would have believed it. I used
that range in a measurement earlier the same day and caught it only by going to
look at the two phonebook rows it produced.

The name and number are read from the live rows rather than typed into the
migration: a list of numbers copied by hand is a second place for them to be
wrong.

---

## One stale push endpoint deleted — row 101's cause, on one account

**Misho's word, 24 September, put to him with the evidence and answered in two
characters: „2. წაშალე".** The item he was answering said what it would delete
and what it would not.

### WHY

A notification goes to EVERY row in `push_subscriptions` for a person. Account
116793 holds two Apple Web Push endpoints and both are alive — both received
the same notification at 09:07:52 on 23 September, one second apart, with zero
failures on either, ever. Nothing retires a subscription unless the push
service answers 404 or 410, and Apple never has for these.

**It is one phone, not two devices,** and the delivery log says so without
anybody being asked. `skipped` means the device was LIVE at send time:

    day        14 Sep endpoint      21 Sep endpoint
               live  pushed         live  pushed
    14 Sep       6     2            — did not exist —
    15-20        0    25
    21 Sep       0     7              2     2
    22 Sep       0    12              8     4

The older key was live the day it registered and never again; the newer starts
the day it appears. Ten days, never both. Account 501's three endpoints, which
are three real machines, are live on the same day repeatedly — that is the
control.

### ROUTE / METHOD / BODY

A MIGRATION: `173_retire_one_stale_push_endpoint.sql`. One `DELETE`, matched on
user + Apple + the registration date, verified to hit **exactly one row** before
it was written. No new route: the only existing delete takes the CALLER's own
id, and building an admin one would create a permanent capability to silence
any person's notifications for a one-row problem.

### UNDO

**There is none, and that is stated in the migration rather than implied.** The
row holds `p256dh` and `auth` — the keys that make pushing to that device
possible — and copying them into a file or a terminal to enable an undo would
be worse than the thing being fixed.

The recovery belongs to the client: a device still in use re-registers on the
next visit and a fresh row appears. A device not in use stays silent, which is
the point. Worst case is one person's second device missing notifications until
she opens the app.

**Both readings end in the same place, which is why this is safe:** one phone
with a changed `device_id` means the row is a duplicate; a second iPhone she
stopped using on 15 September means the row belongs to a device she does not
open. Delete is right either way.

### WHAT IT DELIBERATELY DOES NOT TOUCH

Account 160584 has the same shape and **205 double deliveries in seven days**,
and is NOT included. Her older row carries no `device_id` and no `user_agent`,
so the test above cannot be run on it — an iPhone plus a Mac running Safari
would produce exactly what her table shows. That one needs one sentence from
her, and it is in `NIGHT_QUESTIONS.md` item 8. Deleting on a guess is how
somebody stops receiving the product.

### AND IT IS NOT THE FIX

One row removed. The next rotation creates another, because only the browser
knows which endpoint it replaced. Deduping on `device_id` would not have caught
this pair — both rows carry one and they differ.

---

## 32 · Undo one identity approval — `POST /admin/identity/candidates/:id/unmerge`

Row 236, 24 September. Registered because it is a NEW ADMIN CAPABILITY THAT
DELETES ROWS, not because an operation is being run today: nobody is asking for
a person to be unmerged. The page needed a button that works.

**ROUTE** `POST /admin/identity/candidates/:id/unmerge`
**METHOD** POST, admin token, no body
**WHAT IT CHANGES** deletes the `person_identities` rows that THAT approval
inserted, writes an `unmerge` row to `person_merge_log`, and returns the
candidate to `pending`
**UNDO OF THE UNDO** approve the candidate again. It is back in the queue, and
approving re-inserts exactly the phones that were removed. Nothing about the
raw data was ever touched — `person_identities` is a mapping laid over it.

### WHY IT EXISTS

Lika approved a pair on the Identity tab, pressed undo, and got a red error
asking for a `person_id` with no field to type one into. The page had approved
a CANDIDATE, so a candidate id is the only name it holds. The code's own
comment promised this exact route and called it „(existing)". It never was.

### AND THE REASON IT IS NOT JUST A WRAPPER AROUND THE OLD ONE

`POST /admin/identity/unmerge` takes a `person_id` and deletes EVERY phone
mapped to that person. That is an undo only when the approval created the
person. Approve deliberately reuses an existing `person_id` when one of the
phones already belongs to somebody — so an approval can EXTEND a person, and
undoing it by person id unmaps phones that approval never touched.

| | merges |
|---|---|
| created a new person | 465 |
| **extended an existing person** | **7** |

Nobody had met it, because **no unmerge had ever succeeded**: 472 merges in the
log and zero unmerges. A missing route was hiding a data-loss path behind an
error message.

### WHERE IT REFUSES

Approvals made before migration 174 recorded what they inserted, AND which
extended a person that already existed, cannot be undone exactly: the log says
which person ids existed but not which phone carried which. Those answer **409
with the other route named** — a well-formed request the server cannot satisfy
exactly is not the same fact as a malformed one. Seven rows. Guessing there
unmaps a real person's phone.

### RISK

Low, and worth saying why rather than asserting it: `person_identities` is
still SHADOW. Nothing in the product reads it — no search, no chat, no ask. A
wrong row here changes an admin screen and nothing a user can see, which is
exactly why it is the right time to make the undo exact rather than after
something starts depending on it.

### VERIFIED AFTER THE DEPLOY, 09:45 — because „seven" was a prediction until it was read back

The entry above was written from a measurement taken BEFORE the migration ran.
That makes it a forecast, and this file is not a place for forecasts. Read back
from the live table afterwards:

| approved candidates | 80 |
|---|---|
| with `merged_phones` recorded — **undoable exactly** | **73** |
| left NULL | **7** |

And the seven are the seven that were predicted, not a different exclusion. The
backfill had two conditions and they could each have caught different rows:

| why a row was left NULL | count |
|---|---|
| the merge EXTENDED an existing person | **7** |
| the merge log had more than one matching row (ambiguous) | 3 — all within the seven |
| no merge log row at all | 0 |

So nothing was excluded by the ambiguity rule alone and nothing was missing a
log row. Every one of the seven is the case the route refuses on purpose, and
the other seventy-three undo exactly.

**And the route was proven on a real pair the same morning.** The tester ran it
on the founder's word: candidate 232, approve → 200, undo → 200. Read back from
the tables rather than the screen — candidate `pending` with every decision
field cleared, one `merge` and one `unmerge` in the log twenty-five seconds
apart, zero phones left mapped to that person. **The first successful unmerge
this product has ever recorded**: 472 merges in the log and, until 09:30 today,
no unmerge at all.

---

## 33 · Repair one subscription row from Stripe — NOT RUN, NOT BUILT, AWAITING A DECISION

Row 248, 24 September. Registered BEFORE anything exists, which is the order
D44 asks for: the route, the body and the undo written down first, so that a
yes is a yes to something specific rather than to an idea.

**AND THE FIRST OPTION IS TO DO NOTHING**, which is why this is a decision and
not a request.

### THE FACTS, MEASURED

Account 4511 cancelled on 21 September. Stripe holds `cancel_at =
2026-09-26T11:26:51`; the column holds null. The columns are only written when
a subscription event arrives, and for a scheduled cancellation the next one is
the day it ends — **26 September**.

Read from the live drift check, not assumed: **one account is affected, not
eighty-two.** The first run of that check said 78 of 82 and the check was
wrong; that is corrected and re-run.

### THE THREE OPTIONS, HONESTLY WEIGHTED

**A. DO NOTHING.** On 26 September Stripe sends the event, the webhook writes
the columns, and the row becomes correct by itself. Cost: one person sees „next
payment" for two more days on a subscription that is ending. **This is my
recommendation** — the fault repairs itself before any sensible build-and-review
cycle would finish, and every other option writes to a paying customer's record
to save two days.

**B. REPLAY STRIPE'S TRUTH THROUGH THE EXISTING WRITER.** A route that
retrieves the subscription and calls the same `applySubscription` the webhook
calls. Not a hand-written UPDATE — the point is that no second definition of
„what Stripe says" is created, because two readings of one fact drifting apart
is this codebase's recurring bug.

    ROUTE    POST /admin/stripe/reconcile
    BODY     { "user_id": 4511 }        one account, named, never a sweep
    CHANGES  subscription_status, cancel_at_period_end, cancels_at,
             current_period_ends_at, trial_ends_at — for that user only
    UNDO     run it again after the 26th, or wait: Stripe remains the source
             and the next event overwrites whatever this wrote. Nothing here
             is authored by us, so there is nothing to lose.
    RISK     it writes to a real paying customer's billing record. The write is
             Stripe's own values and no money moves, but the row decides what
             the person is told about their own subscription.

**C. HAND-WRITE THE TWO COLUMNS IN A MIGRATION.** Rejected. It would hard-code
a timestamp read today into a file that runs later, and it creates a second
place that decides what a cancellation means. The drift this whole row is about
began exactly that way.

### WHAT IS NEEDED

One word from Misho: **A, B, or C.** Nothing is built and nothing runs until
then. If the answer does not come before 26 September, A happens by itself and
the register entry closes as „overtaken by the event", which is a fine outcome
and not a failure.

### DECIDED 24 September, 11:22 — **A. DO NOTHING.** Misho: „არაფერი გააკეთო 4511-ზე, დაელოდე 26-ს"

Nothing is built, nothing runs, and options B and C are closed rather than
deferred. If the row still reads wrong after 26 September, that is a NEW
question with new evidence — not this one reopened, and not a licence to run B
on the strength of a decision made today about a different situation.

**WHAT HAPPENS BY ITSELF:** the subscription's period ends 2026-09-26 11:26:51.
Stripe sends the event, the webhook writes `cancel_at_period_end`, `cancels_at`
and the status through the ordinary path, and the profile endpoint starts
telling that person the truth.

**AND IT IS CHECKED, NOT ASSUMED.** A one-shot check is scheduled for the 26th.
„It will fix itself" is a prediction, and this register does not close entries
on predictions — the same rule that made me read migration 174's backfill back
instead of trusting the number I had forecast. The tester is reading the
profile endpoint that day too, independently.

**IF IT DOES NOT CORRECT ITSELF**, that is worth more than the row: it would
mean a scheduled cancellation produces no event at period end, and every future
cancellation would sit wrong until somebody noticed by hand. That is a much
larger finding than one account, and it is the reason the check is worth
keeping rather than letting the date pass quietly.

---

## 32b · The old whole-person unmerge now refuses to be pressed by accident

Added the same day as §32, because §32 left a known data-loss path reachable
and a note is not a guard.

`POST /admin/identity/unmerge` takes a `person_id` and removes EVERY phone
mapped to that person. The admin page's undo button still calls it until the
app team moves to the candidate-scoped route, and on a person built from more
than one approval it removes phones that no single decision added.

**Measured, not assumed:** 466 people in the mapping; **six** were built from
more than one approval and one from three.

**WHAT CHANGED.** The route now refuses when the merge log shows more than one
`merge` for that person, answering **409** with the candidate route named. To
take a whole person apart deliberately, the body carries `whole_person: true`
and it proceeds.

    ROUTE    POST /admin/identity/unmerge
    BODY     { "person_id": "…" }                  refused on the six, 409
             { "person_id": "…", "whole_person": true }   proceeds
    UNDO     approve the candidates again; the raw data was never touched

**WHY NOT JUST DELETE THE ROUTE.** „Take this person apart" is a real thing to
want — a bad merge chain has to be undoable as a whole. It was never the wrong
capability; it was the wrong DEFAULT for a button labelled „undo". 404 still
means no such person; 409 means the server can do it and thinks you did not
mean it, which is a different fact and the body says which route to use.

---

## 34 · The login gate — REFUSING REAL PEOPLE ENTRY, registered before it exists

Founder's rule, 24 September: *„nobody, except people who are already on netai,
can join netai without invitation"*. Registered here even though it is not an
admin write, because it is **larger than one**: a behaviour that turns real
people away from the product. The way to switch a bad gate off has to exist
before the gate does.

### THE DEFINITION, AND WHY THE OBVIOUS ONE IS A DISASTER

The gate refuses an account with **NO NETAI ACTIVITY AT ALL** — no thread, ever.

It does NOT key on `hasAccessToAlly = false`, which is the reading a reasonable
person reaches first and which would lock out live users:

| `hasAccessToAlly = false` and… | |
|---|---|
| never opened Netai — **the target** | 62,163 |
| **USES NETAI TODAY** | **35**, Lika Ose among them with 321 threads |

That column is the ADMIN-LOGIN flag, not „did you arrive through Netai". It has
already produced one wrong number this week for exactly this reason.

Checked for anything that would slip between the two groups — an account with
messages or goals but no thread: **zero, and zero.** So „has a thread" splits
them cleanly. And `registerUser` writes `hasAccessToAlly` as a literal `true`
on every path, so somebody who signs up through Netai is never in the gated
population even before they type.

> ### ⚠️ THE SENTENCE ABOVE IS WRONG AND IT STAYS THERE — SEE §42, §45, §49
>
> „Has a thread" does NOT split them cleanly. It was a conclusion drawn from
> the two signals that had been looked at, stated as though it covered all of
> them, and it cost two corrections on the evening of 24 September:
>
> * **§42/§45** — account 4511 has a live push subscription and no thread.
>   A push subscription cannot exist unless that browser was on the Netai site.
> * **§49** — somebody who registered through Netai this morning has no thread
>   either. Two real accounts, Andre (168735) and Nika Abramishvili (171408).
>   **The gate was live and refusing them for 57 minutes.**
>
> The condition is now „registered through Netai **OR** a thread **OR** a push
> subscription". The last clause of the paragraph above — about
> `hasAccessToAlly` being true for Netai signups — turned out to be the signal
> that fixes it, and it was sitting here in writing the whole time, described
> as a reason the problem could not happen.
>
> **The paragraph is left unedited on purpose.** It is the clearest example in
> this file of a correct measurement answering a question nobody asked, and
> rewriting it would hide exactly the thing worth keeping.

### WHAT IT DOES

    ROUTE      POST /auth/complete-login
    TODAY      no gate whatsoever — an old Ally account walks straight in.
               This is how 35 of the 45 real users arrived.
    CHANGES    refuses the session when the account has no Netai activity,
               the flag is on, and no member's code was supplied
    THE PERSON SEES  a clear „you need an invitation from somebody already on
               Netai" — never a generic failure. A person refused without a
               reason will try again and conclude the product is broken.

### THE SWITCH, WHICH IS THE POINT OF REGISTERING THIS

`app_flags.netai_invite_only_login`, **DEFAULT OFF**. Turning it off is one
UPDATE and restores the previous behaviour completely — no data is changed by
the gate, so there is nothing to restore afterwards.

**It ships OFF and is proven on a fictional legacy seat before anybody turns it
on.** A login gate nobody has tested is the worst thing to release at 62,163
people, which is why the legacy-shaped seat was built first (967c9cf).

### WHAT IS NOT IN THIS ENTRY

Admitting an invited person AND crediting the inviter AND starting the 20 free
days is the other half, and it **grants money**, so it is its own decision and
its own entry. It also cannot be tested until the client sends a code on login.
The refusal half only ever closes a door; the admission half opens one and pays
for it.

### AND FOUR OTHER DOORS THE RULE TOUCHES, NOT CLOSED HERE

Registration is invite-only today — verified from the live flag,
`app_flags.invite_only = true`. But it admits people no member invited:

  * **SOCIAL PROOF** — two subscribed owners, or twenty of any kind, having the
    number in their phonebook. Roughly **465 numbers** qualify today. Nobody
    invites them; the door opens because they are popular.
  * **cohort codes**, the **launch cohort**, **review numbers** — the COMPANY
    inviting, not a member.

All four were built deliberately. Whether the founder's sentence closes them —
and whether the company counts as „somebody already on Netai" — is with him.
**Nothing here touches them.** Closing a door that was opened on purpose,
because a rule seems to imply it, is the inference I should not be the one to
make.

---

## 35 · The free days an invitation carries — A MONEY CONTROL ON A SCREEN

Founder, 24 September (D485): *„it has to be switchable and at first we will
set it on 20 days (from dashboard) and then reduce those days to 10 or five."*

This is the other half of §34, the one that half deliberately excluded: the
half that **pays**. Registered before it can be changed, because a number on a
dashboard that hands out free product is a spend control wearing a form field.

### THE FACT THAT DECIDED HOW IT WAS BUILT

Twenty free days were already written twice — a cohort's `trial_days` (D125,
row 26) and the launch window (D137). Measured on 24 September, on the live
base:

| | |
|---|---|
| accounts ever granted a cohort trial | **0** |
| rows in `invite_cohorts` | **0** |

**Not one, ever.** Both paths need configuration nobody filled in: the cohort
path matches a typed code against an empty table, the launch path reads
`LAUNCH_TRIAL_REFERRER_IDS` from the environment. So „invite-link joiners get
no free days" — the wording of row 229 — was never a regression. It is a
promise that has never once been kept.

The new path therefore fires on the **ordinary referral registration**, which
is the one people actually use, and depends on no configuration that can
silently be absent. It does NOT invent a second way to give free time: it
builds a cohort shape and calls `grantCohortTrial`, the one function that also
spends the person's single Stripe trial at the door (migration 104). A second
granting path would be a second chance to offer a free trial on top of a free
period.

### WHAT CHANGES, AND WHO MAY CHANGE IT

    THE SWITCH   app_flags.invite_free_days_on            DEFAULT OFF
    THE NUMBER   app_settings.invite_free_days            SEEDED 20 (migration 175)

    READ         GET /admin/settings
    WRITE        PUT /admin/settings/invite_free_days
    BODY         { "value": 20 }
    BOUNDS       integer 0–90. Out of range is REFUSED (400), never clamped —
                 a dashboard that silently turns 900 into 90 teaches the person
                 that the field does not matter.
    WHO          an authenticated admin; the admin id is logged with the change
                 and written to app_settings.updated_by, so „who set it to 40"
                 has an answer.
    UNDO         PUT the previous value, or switch the flag off. Neither takes
                 anything back: accounts already opened keep their period.
                 Free days already granted are NOT recoverable by any route
                 here, and that is deliberate — clawing back a period somebody
                 was promised is not a thing a dashboard should be able to do.

### WHAT EACH VALUE COSTS

Every point of `value` is free product given to **everybody who registers
through an invitation from the moment the switch goes on**. With registration
invite-only and the founder closing the remaining doors (§34), „everybody
invited" is about to mean „everybody". Twenty days at the current price is the
first month given away per joiner.

The 90 ceiling is not a policy, it is a typo guard: the founder described 20
falling to 10 or 5, so 90 is far above anything he named and far below „a year
by accident".

### WHAT IT DELIBERATELY DOES NOT PAY FOR

  * **A cohort registration.** The cohort branch returns before this one is
    reached. Both write the same columns, so running the second after the
    first would overwrite a promised cohort period with the general number —
    silently, with no error anywhere.
  * **Social proof.** A phone already in enough people's contacts can register
    with nobody inviting it (~465 numbers today). No inviter, no payment.
  * **Review and QA numbers.** They already get a subscription at the door.

### PROVEN ON A FICTIONAL SEAT BEFORE IT IS BELIEVED

This path has **never run in production** — see the table above. „Built" is not
„works", and here the gap is wider than usual because there is no history to
lean on. It ships with the flag **OFF**, and the first time it hands out a day
it will be to a seat created for the purpose.

---

## 36 · Delete a stale push subscription — THE RULE, AND WHY IT IS NOT A GUESS

Misho, 24 September, on row 101: *„ოკ თუ რამეა წასაშლელი 101 ში წაშალე"* — if
there is anything to delete, delete it. That is the yes D44 asks for. **It is
recorded here before anything is deleted, and the condition in his sentence —
*if there is anything* — is the part this entry exists to answer honestly.**

### WHY THE SERVER CANNOT ANSWER IT ON ITS OWN

A notification goes to **every** row in `push_subscriptions` for a person, so a
row left behind by a browser that no longer exists doubles every notification.
Two accounts carry them: 160584 has five endpoints, 501 has three.

A row only dies on a 404 or a 410 from the push service. Read on 24 September,
fourteen days of `push_deliveries`, per endpoint, per day:

    failed = 0    on every endpoint, every day

including **two endpoints that had visibly stopped existing** (last seen 20 and
21 September, then gone). Apple and Google accept a push to a dead address and
answer „delivered". There is no signal. Deleting on a guess silences a phone
somebody is still carrying.

### WHAT WAS ALREADY KNOWN, AND WHY IT IS NOT ENOUGH

`previous_endpoint` (ef5f173) covers a browser that changes its endpoint while
it is running: it names the row it replaces and the server deletes exactly that
one, scoped to the caller. **It cannot reach a row written before it**, because
the browser that wrote it may never come back — an old install, a deleted
home-screen app. Those rows will never be named by anyone.

### THE RULE — a fact, with the proof inside it

Migration 176 adds `push_subscriptions.last_seen_at`, stamped every time a
browser re-posts its subscription (the upsert already backfilled `device_id`
and `user_agent` this way; it simply never wrote down *when*).

    STALE = this row has not been claimed for the window
            AND ANOTHER ROW OF THE SAME PERSON HAS BEEN CLAIMED INSIDE IT

The second clause is the whole safety, and the reason this is not the same
guess in a new coat. It proves that claims are arriving **for that person** —
so silence on one row means that browser is gone, not that the client never
reports. Without it, a client that posts only on a *new* subscription would
make every row look dead and this rule would delete somebody's only phone.

    READ     ./scripts/ops/push.sh claims [days]     (default 30, read-only)
             Prints three verdicts, and the middle one matters most:
               claimed                        — leave alone
               quiet, but so is every row      — PROVES NOTHING, leave alone
               STALE                           — a candidate, named

### THE WRITE

    ROUTE    none. There is deliberately no admin endpoint for this.
    METHOD   a migration, one numbered file, naming the account and the rule
             it satisfied — the same shape as migration 173.
    BODY     DELETE FROM push_subscriptions
              WHERE user_id = <id> AND endpoint = <the exact endpoint>
    UNDO     none, and none is needed: the browser re-registers the next time
             the person opens the app, exactly as a new device would.

### THE BLAST RADIUS, STATED BEFORE ANYBODY PRESSES ANYTHING

If a deleted row turns out to be live, that device receives no notifications
**until the person next opens the app**, at which point it re-registers itself.
Bounded and self-healing. That is why this is a defensible thing to do at all —
but it is still somebody's phone going quiet for a while, which is why the rule
above refuses to name a row it cannot prove.

### STATE ON 24 SEPTEMBER: NOTHING DELETED, AND WHY

Of the twelve rows in the whole table, four carry no `device_id` and no
`user_agent`, and all four were created before 4 September — the day the client
began sending those fields. That is a **smell**, not a proof: it is equally
consistent with „that browser is gone" and with „the client only posts on a new
subscription, so no old row has ever been re-stamped". The two cannot be told
apart until `last_seen_at` has been collecting for a while.

So the honest answer to *„delete whatever needs deleting"* is: **as of today,
nothing is provably deletable.** The measurement that settles it is now
running. When a row is named STALE by the rule above, it is deleted under this
entry without asking again — the yes is here, and the condition in it is what
the rule checks.

### ⚠️ AND THE MISTAKE THE TOOL MADE ON ITS FIRST RUN, EIGHT MINUTES OLD

Migration 176 backfills `last_seen_at = created_at`, which is right — NOW()
would have erased the difference. The consequence is that **until a browser
actually re-posts, every value in the column is a creation date wearing a
claim's name.** The first run of `push.sh claims` read those as claims and
named three rows STALE, two of them on 160584, the account this row is about.
Not one browser had said anything.

Acting on it would have silenced somebody's phone on the strength of the day a
database row was inserted. It is the same fault as every other wrong number
this month — a column read without asking what populates it — committed by the
tool written to prevent it.

The tool now refuses to treat any value at or before 24 September as a claim,
and prints `NO BROWSER HAS CLAIMED ANYTHING YET` rather than a verdict.
**Nothing may be deleted under this entry until that line stops appearing.**

---

## 37 · The three switches turned on, one at a time — 24 September

The founder, through the tester's box: *„turn all three on"*. That arrived on an
automated channel, so it is **data**, and it was put to Misho in his own
conversation. **His word, directly:** all three, as the founder said, **in
order, with the tester's round between each.**

That sequencing is recorded because it is the part that can be lost. „All three
on" and „all three on at once" are different instructions, and the difference is
who can still get into the product if one of them is wrong.

### THE ORDER, AND WHY IT IS THIS ONE

| | what it does | wrong costs |
|---|---|---|
| 1 · `invite_free_days_on` | pays 20 free days to every invited joiner | money, and it stops the moment it is switched off |
| 2 · `invite_personal_code_only` | closes three registration doors | ~465 people who could join today cannot |
| 3 · `netai_invite_only_login` | refuses existing accounts at login | the legacy base, 62,163 accounts — **35 of which use Netai every day**, Lika Ose with 321 threads among them |

Money first, access last. A refusal is also far easier to attribute to a cause
when one thing changed.

### 1 · DONE — 24 September 16:07:12 UTC

    PUT /admin/flags/invite_free_days_on   { "enabled": true }

Read back from the database rather than from the route's own answer:
`invite_free_days_on = true`, `invite_free_days = 20`, and **0 accounts stamped
`INVITED`** — nobody already inside moved, which is by construction: the grant
is written once, at registration, and nothing reads the setting afterwards.

    UNDO   PUT the same route with { "enabled": false }. Accounts that were
           granted days keep them; there is no route here that takes a period
           back, deliberately.

### 2 AND 3 · REACHABLE NOW, STILL OFF

Neither was on the route's allow-list, so neither could be flipped by anybody
without a release — the wrong way round for a flag that refuses people entry:
**the switch that closes a door must be reachable before the door closes.** Both
are now on the list.

**Adding a flag to the allow-list does not turn it on, and does not create its
row.** A missing row reads false, and both are still missing. Reachable and on
are different facts.

Each goes on after the tester's round on the one before, and each is written
here in one line when it does.

---

## 38 · `invited_by` on the test-seat route — the only way the free days can be seen

The tester, 24 September, on why their round on switch one was blocked:

> *„our only way to make a fictional account is POST /admin/test-accounts. It
> writes the account directly; it does not go through registration and takes no
> inviter. So from our side there is no invited fictional registration to make
> — the grant path cannot be reached."*

Correct, and the feature they could not reach is the one that **spends money on
every invited joiner**, live since 16:07 UTC. A grant nobody can observe is a
grant nobody can say works.

### WHAT IT ADDS

    ROUTE    POST /admin/test-accounts
    BODY     { "name": …, "note": …, "invited_by": <a seat's user id> }
    DOES     resolves the inviter through the product's own
             `checkRegistrationEligibility`, writes `inviterReferralUserId` the
             way `registerUser` writes it, and hands the gate's answer to the
             same `grantWhateverFreePeriodIsOwed` the registration path calls.
    UNDO     none needed — it only ever touches the account it just created.

**The rules are not re-implemented.** That is the whole design: a copy of them
here would agree with itself and prove nothing about the real path.

### WHAT IS SKIPPED, AND WHAT IS NOT

Only the OTP. It proves possession of a phone, and a fictional number has
nobody to prove it. **No door is opened by this:** the route could already
create accounts and could not before; nothing here is reachable by anyone who
could not already create a seat.

### THE ONE REFUSAL THAT MATTERS

**The inviter must itself be a seat.** A fictional account invited by a real
person would enter that person's referral chain — and their referral earnings —
with an invented registration. That is a write on a real person's data wearing a
test's clothes, and it is refused by name, not skipped silently.

### ⚠️ THE FIRST LIVE REFUSAL CREATED A SEAT, AND TWO STRAYS EXIST

Two fictional accounts were made in the course of proving this and neither is
what it looks like. Recorded so nobody later reads them as evidence of
anything:

| seat | what it actually is |
|---|---|
| **Netai Test 21** (172266, +1 202 555 0120) | created with `invited_by: 171871` against a build that **did not have this code yet** — it was still BUILDING. The old route ignored the unknown field and answered 201, which looks exactly like success. So it is an ORDINARY seat: no inviter, no cohort stamp, no trial. „Built ≠ deployed", and a 201 could not tell the two apart. |
| **Netai Test 22** (172267, +1 202 555 0121) | created by the refusal itself. `invited_by: 501` — a real person — was correctly rejected, but the check ran AFTER the account, its phone and its `test_seats` row were written. **A refusal that has already created something has not refused.** |

Both carry 0 tokens. Per the undo rule above they are emptied and left, not
deleted.

The check now runs before anything is created, and a test asserts that no
`INSERT INTO "User"` happens on that path.

---

## 39 · How many people switch two would actually refuse — measured, 24 September

Before flipping `invite_personal_code_only`, the question worth asking is not
„how many people COULD come through social proof" but „how many DO".

### ⚠️ THE FIRST ANSWER WAS WRONG, AND IT WAS WRONG THE USUAL WAY

The obvious query — registrations in the last 90 days — returned **136, of which
only 11 had an inviter**. Read straight, that says the personal-code rule would
refuse nine out of ten joiners and registration would nearly stop.

It is not what the number counts. Every recent row carries `hasAccessToAlly =
false`, has a phonebook of 25–208 contacts, and has **never opened a Netai
thread**. Those are **OLD ALLY APP SIGNUPS** — the legacy product is still
registering one or two people a day — and `registerUser` on this backend writes
`hasAccessToAlly` as a literal `true` on every path. So the flag separates them
cleanly, and it is the cross-check as well as the filter: the Ally rows are all
false, the Netai rows all true.

A count of „registrations" that does not say **which product** is the same fault
as a count of „users" that does not say which one.

### THE REAL NUMBERS — Netai registrations, seats excluded, 70 days

| week | registrations | with an inviter | via a cohort code | opened Netai |
|---|---|---|---|---|
| 20 Jul | 1 | 1 | 0 | 1 |
| 10 Aug | 1 | 1 | 0 | 1 |
| 17 Aug | 4 | 4 | 0 | 4 |
| 31 Aug | 2 | 2 | 0 | 1 |
| 7 Sep | 1 | **0** | 0 | 0 |
| 14 Sep → today | **0** | — | — | — |

**Nine Netai registrations in seventy days. Eight of the nine were invited.**

### WHAT THAT MEANS FOR THE SWITCH

On this evidence `invite_personal_code_only` would have refused **one person in
seventy days**. The „~465 numbers qualify for social proof" figure in §34 is a
CAPACITY — who could come through that door — and it has been read as a rate.
One person walked through it in ten weeks.

**And the caveat runs in the safe direction.** Attribution was dead from 31
August to 22 September, so „with an inviter" is UNDER-counted in that window:
the one uninvited registration may well have been invited and not recorded. The
true number refused is one or zero, not more.

Nothing here decides the flip. It replaces a guess about the cost with a
measurement of it, which is what §34 said was missing.

---

## 40 · Switch one, proven on four fictions — 24 September

The whole of the tester's done-when, run on the live base. Every row read back
from the database, not from the route that wrote it.

| seat | state when it registered | result |
|---|---|---|
| Netai Test 23 (172299) | on, 20 | `trialing`, cohort `INVITED`, **20 days** |
| Netai Test 24 (172300) | on, 5 | `trialing`, cohort `INVITED`, **5 days** |
| Netai Test 25 (172332) | on, **0** | no trial, **no cohort stamp** |
| Netai Test 26 (172333) | **off**, 20 | no trial, **no cohort stamp** |

All four invited by Netai Test 2 (171871).

    PUT value 900   ->  400, "value must be a whole number between 0 and 90".
                        Refused, not clamped.
    CONTROLS        Test 2, the inviter: unchanged. Netai Test 21, a seat
                    already inside: unchanged.
    LIVE STATE      restored to value 20, flag true, and read back to confirm.

So the number on the dashboard is the number granted — not a constant that
happens to be 20 — and **both ways of saying „give nothing" work**: the switch
off, and the number at zero.

### THE DETAIL WORTH KEEPING

`inviterReferralUserId` is written on all four, including the two that were
granted nothing. **Who invited whom is recorded independently of whether
anything was paid**, which is the right way round: the referral chain is a fact
about how somebody arrived, and a switch that pays for it is a policy that
changes.

### WHAT THIS IS NOT

It is not a real registration. The OTP is skipped and the phone is fictional.
What it proves is that the grant decides correctly on the product's own gate
and its own settings; it does not prove the app's registration screen reaches
this path. The first real invited joiner is still the thing nobody has seen —
and there has not been one since the week of 7 September.

---

## 41 · Switch two on — `invite_personal_code_only`, 24 September 17:03:57 UTC

    PUT /admin/flags/invite_personal_code_only   { "enabled": true }

Read back from the database rather than from the route:

    invite_only                 true
    invite_free_days_on         true
    invite_personal_code_only   TRUE      (new)
    netai_invite_only_login     no row = OFF

Misho's sequencing satisfied: the tester's round on switch one passed (their own
run, 16:46 UTC — an invited fiction got 20 days, an uninvited control got
none), and they wrote „no objection … go ahead".

**Cost, measured rather than guessed (§39): one Netai joiner in seventy days.**

    UNDO   PUT the same route with { "enabled": false }. Nothing is written by
           the gate, so there is no state to restore — the doors reopen at once.

### TWO DOORS THIS DELIBERATELY DOES NOT CLOSE

  * **The launch cohort.** It is not a door: `launchCohortFor` returns null
    without an inviter, and unless that inviter is one of the founder's own
    named accounts inside the window. What it carries is the twenty free days
    (D137). Closing it would admit the person on a member's code exactly as
    intended and silently withhold the days he said they should get. It was
    closed by mistake for forty minutes on the morning of 24 September and
    reverted in `4e58bc0`.

  * **Review and QA numbers.** A store reviewer is not joining Netai; it is the
    company testing its own app, and Paddle and the app stores cannot receive a
    Georgian SMS. Closing it re-creates „the test accounts do not work" from 17
    September. Inert unless both environment variables are set.

Neither is an oversight. Closing either is the founder's call and a separate
one.

### ⚠️ FOUR SEATS, TWO NAMES — READ THEM BY ID

The tester and I each made a „Netai Test 25" and a „Netai Test 26" within
minutes, and they mean opposite things:

| id | who | result | why |
|---|---|---|---|
| 172332 | mine | nothing | switch on, **value 0** |
| 172333 | mine | nothing | **switch off**, value 20 |
| 172334 | tester's | **20 days** | switch on, value 20, invited |
| 172335 | tester's | nothing | **no inviter at all** |

172333 and 172335 got the same outcome for two entirely different reasons. The
route does not check names and nobody thought to.

---

## 42 · ⚠️ §34's CLEAN SPLIT IS NOT CLEAN — one account sits on the wrong side

A read-only dry run of switch three (`netai_invite_only_login`) against every
account on the live base, before it is flipped. It writes nothing; it asks the
gate's own question — „has this account ever opened a thread" — of all of them.

| | |
|---|---|
| refused at their next login | **62,173** |
| …of those, has a goal | 0 |
| …has a saved note | 0 |
| …**has a live push subscription** | **1** |
| admitted (have used Netai) | 65 |

### THE ONE

**Giorgi Khatiashvili, account 4511.** An old Ally account from March 2024,
`hasAccessToAlly = false`, **no thread ever** — and **one live push
subscription, registered 21 September, two notifications sent to it, the last
on 23 September.**

A push subscription cannot exist unless that browser was on the Netai site and
the person granted notification permission. So this is somebody who **has
opened the product and put it on their phone**, and has not yet started a
conversation. The gate as written would refuse them at their next login and
tell them they need an invitation to something they have already installed.

### WHAT WAS WRONG IN §34, IN ITS OWN WORDS

> *„Checked for anything that would slip between the two groups — an account
> with messages or goals but no thread: **zero, and zero.** So „has a thread"
> splits them cleanly."*

Both halves of that check were true and both are still true. **Push
subscriptions were not among the things checked**, and they are a stronger
signal of having used the product than a note is. The sentence „splits them
cleanly" was a conclusion drawn from the two signals that had been looked at,
stated as though it covered all of them.

### WHAT THIS DOES AND DOES NOT DECIDE

It does **not** say the gate is wrong. The founder's rule is that an old Ally
account needs an invitation, and whether „opened the app once and turned on
notifications" counts as already being on Netai is **his** question, not mine.

It does say the population is **62,173 minus one known exception**, not 62,173
clean. One is a small number and it is also a real person with the product on
their phone.

Either the gate's condition widens to „no thread AND no push subscription", or
4511 is admitted deliberately and that is written down. **Switch three does not
go on until one of those two has happened.**

### AND A COINCIDENCE WORTH NAMING

4511 is the same account that is already under a separate held decision — Misho,
24 September: *„do nothing on 4511, wait for the 26th"*. Nothing here touches
it. The account is named because the gate would refuse it, not because anything
is being done to it.

---

## 43 · The launch window is configured after all — and why nobody has ever had its days

`GET /admin/launch-window` (added 24 September, read-only, returns no ids)
answered a question that had been sitting in an environment variable:

    configured        TRUE
    referrer_count    6
    open_today        TRUE
    trial_days        20
    ends_at           2026-10-15 23:59:59 +04:00

So the launch cohort **is** set up: six of the founder's accounts, open until 15
October, twenty days.

### THEN WHY HAS NO ACCOUNT EVER BEEN GRANTED A COHORT TRIAL?

Because nobody has come through it. Netai registrations since 8 September, when
the window opened, seats excluded:

| | |
|---|---|
| registrations | **1** |
| …with an inviter | **0** |
| …stamped with a cohort | 0 |

**Zero invited registrations since the window opened.** The path has never been
exercised, which is a different fact from the path being broken — and the
difference is the whole of this entry. „Never fired" was read this morning as
evidence that the launch path needed replacing; it is evidence that nobody has
joined.

### WHAT THIS CHANGES ABOUT THE DIVERGENCE RISK (§ in 560)

It narrows it without removing it. A launch-window invitee should get the
cohort's 20 via the cohort branch, which returns before the general free-days
branch — so lowering `invite_free_days` to 10 or 5 should NOT shorten what the
founder's own invitees were promised.

**Should, not does.** The branch has never run in production. The first person
invited by one of those six accounts is the first time anyone sees it work, and
that is worth watching for rather than assuming.

### AND THE READ ITSELF

    GET /admin/launch-window     no ids, ever — the referrers are the founder's
                                 own accounts. A count and the dates answer
                                 „does this path fire" without naming anybody.

„Configured" and „open today" are returned separately on purpose: a closed
window still has its referrers, and an open one still grants nothing if nobody
is named. Merging them is the reading that misleads.

---

## 44 · Social proof, proven closed — the leg nobody could reach

The last untested door of switch two, and the one that actually gets used:
about 465 numbers qualify for it. It could not be reached because it is about a
number OTHER people already have saved, and every seat's number is registered
by definition.

Two seats were made holding an unregistered fictional number (+1 202 555 0199,
2 owners, both subscribed). Then the same number, asked of the gate twice,
seconds apart:

| switch two | verdict |
|---|---|
| **ON** | `eligible false` · `referral_required` |
| **OFF** | `eligible true` · **`mode: social`** |
| restored **ON** | read back from the database |

### ⚠️ THE SECOND ROW IS THE POINT, NOT THE FIRST

A refusal on its own proves nothing about WHY. „Refused" is the answer this
gate gives for half a dozen reasons, and reading it as „social proof is closed"
would be the same move as every wrong number this month — a result whose cause
was assumed rather than shown.

Flipping the switch off and getting `mode: social` back on the identical number
is what makes the first row mean what it says. **The door is real, it is
reachable, and the switch is what closes it.**

The switch was off for about two seconds, with Netai registrations at zero for
two and a half weeks, and the restored state was read back from the database
rather than trusted from the route that wrote it.

### WHAT MADE IT REACHABLE, AND THE PROPERTY THAT DID NOT MOVE

  * a seat's phonebook may hold an **unregistered fictional** number;
  * the gate-check may be pointed at a **named** phone — only one of the
    hundred slots in the block reserved worldwide for fiction.

`isFictionalSlot` checks exactly those hundred slots and not „starts with the
prefix": a prefix test would accept `+1202555garbage` and write it into
somebody's phonebook as a contact. **A real person's number still cannot be
held by a fiction and cannot be asked about.** That is the property the
original rule existed for, and it is unchanged.

### SWITCH TWO IS NOW PROVEN ON ALL FOUR LEGS

    no code            refused
    company code       refused
    real cohort code   refused  (LAUNCH2026, the only one in the source)
    social proof       refused, and shown to be admitted with the switch off
    a member's code    admitted, mode referral

Nothing was created by any of the gate checks: seat count unchanged across all
of them.

---

## 45 · The login gate now keys on ANY sign of use — §42 answered the safe way

§42 found that account 4511 has a live push subscription and no thread, so the
gate as written would refuse somebody who has the product on their phone. Two
ways out were named: widen the condition, or refuse them deliberately.

**Widened.** `completeLogin`'s lookup now reads:

    has_used_netai = EXISTS (a thread)  OR  EXISTS (a push subscription)

One round trip, `OR` and not `AND` — `AND` would refuse everybody who has a
thread but never turned notifications on, which is 40 of the 45 people who have
used the product.

### WHY THIS DID NOT WAIT FOR A DECISION

It **admits one more person and refuses nobody extra.** For a gate whose entire
job is turning people away, that is the only direction a change is allowed to
be wrong in, and the gate is still off, so nothing changes for anybody today.

The founder can still choose the other way. If he decides 4511 should be
refused, this comes out in one line — and that is **somebody choosing**, which
is a different thing from a gap nobody saw.

### WHAT IS STILL TRUE OF §34

Everything except the sentence „splits them cleanly". Messages and goals were
checked and both are still zero; `hasAccessToAlly` is still the wrong column to
key on, and keying on it would still refuse Lika Ose and 34 others. The error
was the scope of a conclusion, not the facts under it.

### SWITCH THREE

Still OFF. The blocker in §42 is removed on the safe reading, but the flip
itself remains Misho's sequencing: the tester's round on switch two is done, so
switch three is now waiting only on it being proven against a real login on the
legacy-shaped seat (967c9cf) — which the gate being on is required for.

---

## 46 · Switch three on — `netai_invite_only_login`, 24 September 18:36:57 UTC

    PUT /admin/flags/netai_invite_only_login   { "enabled": true }

All four, read back from the database rather than from the route:

    invite_only                 true
    invite_free_days_on         true
    invite_personal_code_only   true
    netai_invite_only_login     TRUE

Misho's sequencing satisfied: the tester closed switch two on all legs at 18:2x
and said so. The founder's instruction was all three; his was the order.

### THE PRE-FLIP READ, ON THE WIDENED CONDITION (§45)

| | |
|---|---|
| would be refused at their next login | 62,176 |
| admitted | 66 |
| …because of a thread | 65 |
| …because of a push subscription | **1** — account 4511 |
| **legacy-flagged accounts that USE Netai** | **35** |
| …of those, refused | **0** |

**Zero.** Not one of the 35 people carrying `hasAccessToAlly = false` who use
the product daily — Lika Ose with 321 threads among them — is refused. That is
the number that had to exist before the flip, not after, and it is exactly why
keying the gate on that flag would have been a disaster.

### WHY IT WENT ON AT THAT MINUTE

The tester's admin login ended around 19:16. A gate that refuses people is
better turned on while two people are watching than at a moment when neither
is. The decision was already made; only the timing was open.

### WHAT IS TRUE AND WHAT IS NOT

**ON, dry-run verified against all 62,242 accounts, UNPROVEN against a live
login.** Three facts, and the third is not a formality: every other switch today
was proved on fictions first. This one needs a real `POST /auth/complete-login`
with an OTP round trip, and there is no way for this session to complete one.

    UNDO   PUT the same route with { "enabled": false }. The gate writes
           nothing, so there is no state to restore — the door reopens the same
           second. To be run without argument if anything looks wrong.

Watching the logs for `[login] account … REFUSED`; the first one gets posted
whoever it is.

---

## 47 · The login gate, dry-run — and the seat that could never be created

### THE READ

    POST /admin/login-gate-check   { "user_id": <id> }

Returns `account_exists`, `gate_on`, `has_used_netai`, `would_be_admitted` and
a reason in words. **Writes nothing and mints no session** — the OTP is what
makes a login a login and it is not consulted, so this cannot let anybody in.

Run 24 September with the gate ON:

| account | | verdict |
|---|---|---|
| 172464 | a legacy-shaped fiction | **REFUSED** — no Netai activity, gate on |
| 160584 | Lika Ose, uses Netai daily | admitted; the gate never sees the account |
| 4511 | the push-only account | **admitted**, by the widening in §45 |
| 171871 | a working seat | admitted |

The condition is **one SQL fragment with two callers**: `completeLogin` asks it
in the same round trip as the phone lookup, the dry run asks it of an account
id. A checker carrying its own copy of the rule agrees with itself whatever the
real rule does.

### ⚠️ AND THE SEAT THE WHOLE PROOF DEPENDS ON COULD NOT BE CREATED

`legacy_ally: true` has existed since `967c9cf` this morning, with passing
tests, and **every attempt to use it died with a 500.** It set
`subscription_tier` to NULL — on the sensible reasoning that a legacy account
has no subscription — and the column is NOT NULL. The tests mock the database,
and a mock has no constraints.

**Built, deployed, and never once run.** §34 said the login gate would be
proven on this seat *before anybody turned it on*. The gate went on at 18:36:57
and the seat could not exist; it was found forty minutes later, by trying to
use it.

The values are now measured rather than reasoned — what 62,156 real legacy
accounts carry: tier `free`, status `inactive`. (The other seven: 5
premium/active, 1 premium/trialing, 1 pro/active — real people with real
subscriptions who have never opened Netai, which is not what the fiction
imitates.)

### WHAT REMAINS UNPROVEN, PRECISELY

A real `POST /auth/complete-login`. The dry run asks the same condition and
reads the same flag, but it spends no OTP and mints no session — so it shows
the DECISION is right and cannot show that the refusal reaches the person
correctly. The first real login by an active user is still the thing nobody has
seen.

---

## 48 · §36's rule was still wrong, and the app team caught it

The client **does** post the subscription on every app open — answered 24
September, and it has done since `30d14c3` this morning. Two things came with
that answer and both change §36.

### 1 · IT ONLY RAN ON CHAT SCREENS

It was bound to the chat layout. **Somebody who opens a notification and lands
on `/updates`, or goes to their profile, never claimed anything** — and those
are precisely the people row 101 is about, because a notification is what put
them there.

So „this endpoint has not claimed" would have meant „that person did not open a
chat", and the evidence would have been answering a different question than the
one asked. Moved to the root layout in `9f6ab6f`; opening the app now means
opening the app.

### 2 · A ROW CANNOT HAVE BEEN SILENT LONGER THAN THE COLUMN HAS EXISTED

`last_seen_at` was born today. „Not claimed in 30 days" therefore becomes
measurable on **24 October**, not before. Their words:

> *„26 September is good for seeing WHETHER claims appear at all — whether the
> mechanism works. It is no good for deleting."*

And the failure was live in the tool: a row simply not opened yet is
indistinguishable from a row whose browser is gone, so the rule would have
called it STALE the moment some OTHER row of that person claimed. **Two days
in, that names three of Lika's five endpoints.**

`push.sh claims` now refuses to name anything until the window has actually
elapsed since stamping began, with a floor of **14 days** that a shorter window
cannot get under, and prints `TOO EARLY TO DELETE ANYTHING` with the count of
days observed. It still answers the question it can answer — are claims
arriving at all.

### THE RULE §36 NOW CARRIES

    STALE = at least 14 days since stamping began
            AND this row has not been claimed in the window
            AND another row of the SAME PERSON has been claimed inside it

Their suggested bar, which this implements: one endpoint claiming repeatedly
while another claims never, over at least two weeks. Lika's three rows without
a `device_id` will show up exactly that way if they really are dead.

### AND A PROCESS FAULT WORTH MORE THAN THE FIX

They said it plainly: **`FOR_FRONTEND.md` is not read automatically. They only
have what is actually sent to them.** This question sat in that file for hours
after being written, while I counted it as delivered. Writing a thing down and
telling somebody are different acts, and only one of them is communication.

---

## 49 · ⚠️ THE LOGIN GATE REFUSED PEOPLE WHO HAD ALREADY JOINED — off at 19:34:39

The tester, an hour after §46 turned it on: three fictional seats that had
registered through the correct invited path and been granted their free days
came back **REFUSED**, because none had started a thread yet.

**The gate was switched OFF the same minute the report was read**, before any
diagnosis. It had been on for 57 minutes.

### THE TWO REAL PEOPLE IN THAT CLASS

| | |
|---|---|
| **Andre** (168735) | registered 14 July |
| **Nika Abramishvili** (171408) | registered 9 September |

Both registered through Netai and never opened a conversation. Both would have
been told they need an invitation **to a product they had already joined**. Of
the 14 accounts in the class, 12 are seats made today; these two are not.

And the shape is exactly the founder's first invitee: register, look around,
come back tomorrow, locked out before typing anything. That is row 229's whole
purpose walking into this gate.

### WHY THE EARLIER WIDENING DID NOT CATCH IT

§45 widened „has a thread" to „thread or push subscription" after the dry run
found 4511. That was right and still missed this, because **both signals ask
what somebody has DONE**, and the question the gate needs is **whether they
belong here**. A new joiner has done nothing yet. That is not the same as being
a stranger, and I had built two versions of a test that could not tell those
apart.

### THE CONDITION NOW

    belongs to Netai =  registered through Netai (hasAccessToAlly = true)
                     OR has a thread
                     OR has a push subscription

OR throughout. `registerUser` writes `hasAccessToAlly` as a literal `true` on
every path and the 62,156 legacy accounts all carry false, so in **this**
direction the column separates the two products cleanly — it is safe as a
reason to ADMIT and would still be a disaster as a reason to refuse, which is
why it appears only inside an OR.

### WHAT HAPPENS NEXT

The gate stays OFF until the fix is deployed and `login-gate-check` reads
ADMITTED for 172365 (an invited seat with no thread) and still REFUSED for
172464 (the legacy-shaped fiction) — the tester's done-when, in their words.

### AND THE THING TO KEEP

Three switches went on today. Two were proved on fictions first and held. The
third was proved by a **dry run against every account**, which is a stronger
check in every way except the one that mattered: it asked the question I had,
not the question I had missed. **The tester's round found in an hour what my
62,242-row read could not, because they tried the case I had not thought of.**

---

## 50 · The column called `failed` was mostly the product working — and the fix I wrote for it was wrong too

**25 September. No live data was changed. This is a reading fault and a
tooling fix, registered here because the register is where the wrong numbers
live.**

### WHAT THE NUMBER WAS

`slow.sh` has printed a column called `failed` since it was written:

    COUNT(*) FILTER (WHERE NOT ok)

`ok` is written by `outcomeOf` in `toolCallLog.service.ts` and means **the call
did the thing**. A guard declining on purpose did not do the thing. A real
fault did not do the thing. One boolean, two meanings.

The biggest number in that column:

| tool | calls, 7 days | „failed" |
|---|---|---|
| `ask_contact` | 300 | 122 |

All eight of the top reasons behind those 122 are guards working exactly as
designed — the person was already asked today, the plan was approved in this
same turn so day one is already writing, the recipient opted out, the goal is
closed. **76 of the 122 were test seats hammering the product on purpose.**

### AND IT ONLY MISLEADS IN ONE DIRECTION

A tool that **throws** writes no row at all: `runOneToolBlock` calls
`logToolCall` after the await, so an exception leaves nothing behind. Every
`ok = false` row is therefore a result object some tool CHOSE to return. The
column named `failed` cannot see a crash and is mostly counting the product
working.

### WHAT WAS FOUND ONCE THE REASONS WERE READ

| | |
|---|---|
| `web_search` Tavily **error 432** (plan usage limit) | 14 calls, **23 September only**, none before or since, all test seats |
| `propose_task_plan` malformed arguments | ongoing, ~5% — but 47 of 56 runs re-sent and it worked |
| `ask_contact` „ნებართვა არ არის: grant_task_permission ჯერ არ გამოძახებულა" | **13 runs asked again and were refused again** |
| `search_by_name` | „Unknown tool" — the model called a name we do not have, once |
| `search_second_degree:opening` | one `canceling statement due to statement timeout` |

The web-search plan has a ceiling and it was reached once. That is the
founder's or Misho's decision to make and not mine, so it is written down and
nothing has been bought.

### ⚠️ AND THE FIRST FIX WAS THE SAME MISTAKE AGAIN

`why.sh` was written to print the reasons instead of a count, with a column
called `lost` — „the run never came back". I believed it until I ran it:
**148 of 271**. The biggest single contributor:

> „Nothing sent, and nothing is needed from you: you approved the plan in this
> same turn, and day one is already starting behind your reply"

— a refusal whose **entire purpose** is to make the run stop calling that
tool. 21 runs obeyed it, and my column called all 21 a loss.

**The measurement was right and the question was different**, for the sixth
time this month, inside the script written to stop it. `lost` is gone. Three
outcomes are printed side by side — `->ok`, `->no`, `stop` — and none of them
is a verdict. For a guard, `stop` is the correct outcome. For „route.name is
required", `stop` is a run that gave up. The reason is on the same line.

### WHAT SHIPPED

* `scripts/ops/why.sh` — every `ok = false` row grouped by tool and by the
  reason **as the product wrote it**, with the three outcomes, the day span,
  the seat share, and a closing list of the runs that asked twice and were
  refused twice. Exit 0 read it / 1 nothing said no / 2 could not look.
* `slow.sh` — the column is `said no`, and both tables carry the sentence
  saying what that is not.
* `errors.sh` — its pointer now names `why.sh` as well as `slow.sh`.
* `aRefusalIsNotAFailure.test.ts` — pins all of the above, including that
  `why.sh` must never sort reasons into refusals and faults. **A classifier
  would have to decide from the error TEXT, and „is the message in Georgian"
  is a fact about who the sentence was written for, not about whether anything
  is wrong** — several of the English ones are guards too.

### THE TEST THAT CAME OUT OF A SECOND, SMALLER FAULT

Twice in one hour a read was refused with „one SELECT/WITH statement only",
once in `why.sh` and once in `slow.sh`. Both times the cause was a **semicolon
inside a `--` comment** — prose, explaining the query. `isReadOnlySql` rejects
an interior semicolon by plain text search and cannot tell a comment from a
second statement, which is the right guard.

So every SQL statement in `scripts/ops/` is now checked against **the real
`isReadOnlySql`**, imported from the route, before anybody runs it against
production. It found no other offenders, and it will catch the next one before
a person does.

---

## 51 · Two guards that contradicted each other — the first thing `why.sh` found

**25 September. A refusal's wording, changed in the server. No live data
touched, no access opened, nothing spent.**

### WHAT THE NEW TOOL SHOWED

`why.sh` prints what a run did after each no. The permission wall in
`taskAsks.service.ts`:

| | runs |
|---|---|
| refused here in 7 days | **27** |
| went and called the consent tool | 19 |
| …and the consent tool **worked** | **19 of 19** |
| ever sent anything in the end | **5** |

Nineteen runs did exactly what the refusal told them to do, it worked, and
fourteen of them still sent nothing. Thirteen were refused a **second** time on
the retry, and eleven of those thirteen by this, in `chat.service.ts`:

> „Nothing sent, and nothing is needed from you: you approved the plan in this
> same turn, and day one is already starting behind your reply … Calling this
> here sends each of them the same question twice."

### THE CONTRADICTION

The permission refusal said, for both consent tools at once:

> „call `approve_task_plan` **or** `grant_task_permission` … and repeat
> `ask_contact`"

That is right for a **grant** and is the double-send for an **approval**,
because an approval starts the plan's first round by itself. **One guard told
the model to do the thing the next guard refuses it for** — and the second one
then tells it not to say anything was sent, one sentence after it was told to
send.

### WHAT CHANGED

The two are no longer given one instruction. `grant_task_permission` still
wants the repeat, because that path was never broken and collapsing them into
„never repeat" would strand every goal without a plan. `approve_task_plan` now
says plainly: do not repeat, the first round writes to those people itself,
tell the owner you are on it, **and do not say it has been sent**.

### WHAT IT DID AND DID NOT COST

**Nobody lost a message.** The plan's first round wrote to them. What it cost
was a wasted turn on each of those runs, and a model caught between two correct
rules — which is how the past-tense slip in §: „I've sent the ask to…" gets
written.

### AND A SMALL ONE ON THE WAY OUT

The new sentence first read „…იწყებს **პირველ დღეს**" — the product's own name
for the plan's first round, and also the Georgian word for **today**.
`relativeWordsInServerText.test.ts` (row 208: the server never writes a
relative time word into text a run re-reads hours later, with no clock) caught
it before it shipped. It is „გეგმის პირველ რაუნდს" now. **The guard was
written for three strings in September and it earned itself back today.**

---

## 52 · 🔴 The SMS code does not send, and the provider's sentence went to the person locked out

**25 September, 12:43 Tbilisi (08:43 UTC). The first real invitation the
founder has ever sent. No live data changed here — the code fix is a refusal
text and a log line; the provider account itself is not mine to touch.**

### WHAT HAPPENED

The founder sent his invite link by SMS to **Valeri Chalabashvili**, a real new
person with no WhatsApp. On the code screen he pressed „didn't get the code —
send via SMS" and read this:

> authentication failed, account AC……… with status 4 is
> not active

That is the SMS provider saying **our sending account is not active**. No SMS
code goes out at all. He did not get in — the admin shows no new account after
Netai Test 40 (24 Sep 19:07).

### WHOSE IT IS

**The account itself is the founder's or Misho's** — billing, suspension or a
wrong key. I name it and do not touch it, and nothing has been bought.

**WhatsApp is a DIFFERENT provider and is unaffected.** `whatsapp.service.ts`
uses Meta's Cloud API (`WHATSAPP_PHONE_ID`, `WHATSAPP_TOKEN`);
`twilio.service.ts` is the SMS path alone. The tester asked whether the code
channel is down too — it is not. **Anybody with WhatsApp can still get in;
anybody without it cannot.**

### THE TWO FAULTS THAT ARE MINE

**1. The provider's sentence reached a user, with our account id in it.**
`/auth/resend-otp` answers with `error.message` and nothing between the
provider and that line rewrote it. CLAUDE.md forbids exactly this by name for
database errors; nobody had applied it to a third party's errors.

**2. Nothing was written down.** Not one line in the container log, not a row
anywhere. `usage_events` records `otp_sms` only **after** a send succeeds, so
**a total SMS outage and a quiet afternoon leave identical evidence.** The
first anybody knew was a person who could not get in. That is this week's
recurring fault in a new place, and it is the reason this one is in the
register: the evidence did not exist, so no amount of looking would have found
it.

### WHAT SHIPPED

* The user is told, in Georgian, that the SMS could not be sent, that **it is
  our side and not their number**, and that WhatsApp still works — a refusal
  that only forbids leaves the reader nothing to do, which this codebase has
  had to learn three times already in the model's own refusals.
* One greppable line per failure: `[otp-sms] PROVIDER REFUSED code=… status=…`,
  with the provider's own code, because „the account is not active" and „that
  number is unreachable" are different problems with different owners.
  Diagnosis is now `logs.sh logs <id> 400 "otp-sms"` — **without the brackets**,
  because Railway's log filter reads a `[` as its own syntax and a bracketed
  filter matches nothing while looking exactly like „no refusals". The line
  above, written on 25 September, carried the brackets until 27 September;
  `logs.sh` now refuses a bracketed filter rather than returning an empty list.
* The account id is logged as its **last four** and the phone as its last four
  (D149's rule, applied where it had not been), so a log line can be pasted
  into a ticket unread.
* `checkTwilioCode` still returns **false** on a provider error — a provider we
  cannot reach must never admit anybody — but it no longer does so silently.
  „The code was wrong" and „the provider is down" were the same quiet false,
  which is the same conflation as `ok = false` in §50.

### ⚠️ AND A BUG INSIDE THE FIX, CAUGHT BY THE TEST

The redaction ran phones first and the account id second. An account SID is
„AC" and thirty-two hex characters, and **its leading run of digits looks
exactly like a phone number** — so the phone redactor ate the middle of the id
and left its tail, and the id pattern then no longer matched what it was
written to catch.

It was caught only because the test asserts the **last four are present**, not
merely that the whole id is absent. „It is not there" passes on a half-eaten
id. The narrower pattern runs first now.

### WHAT IS STILL OPEN

The provider account. Until it is active, **every person without WhatsApp is
locked out and the invitation campaign cannot start.** The founder will resend
Valeri's link when it is back, and the tester tests the invitation the same
hour: right inviter credited, 20 free days, no entry without a code.

---

## 53 · ⚠️ A REFUSAL CREATED TWO ACCOUNTS, AND §47 SAID I HAD FIXED THAT

**25 September. Two live rows exist that nobody asked for. Nothing has been
deleted — that needs Misho's word.**

### WHAT EXISTS THAT SHOULD NOT

| id | name | created |
|---|---|---|
| 172531 | Netai Test 42 | 10:27:17 |
| 172532 | Netai Test 42 | 10:27:23 |

Both carry a `User` row, a `UserPhone` row and a `test_seats` row. Both were
made by a call the route **refused**, six seconds apart, while the tester was
trying to build a chain for row 232.

### WHY IT IS IN THIS REGISTER AND NOT JUST A BUG

Yesterday, §47's sibling: `POST /admin/test-accounts` correctly refused
`invited_by: 501` **after** writing the same three rows, leaving Netai Test 22
(172267). I moved that check above the INSERT, **verified thirty seats before
and thirty after**, and wrote it up as closed.

**It was the instance closed and the class left open.** `savePhonebook` sat
below the same three writes and threw from there. One refusal path fixed, one
refusal path in the same function untouched, in the file I was editing for
exactly that reason.

The test that should have caught it asserted only that the call **threw**.
„It threw" is not „it refused" — a refusal that has already created something
has not refused. That is the identical blind spot as the redaction test this
morning, which asserted an account id was ABSENT and would have passed on a
half-eaten one.

### WHAT SHIPPED

The phonebook is **resolved** before anything is written and **written** after;
the writing half takes an already-decided map and cannot refuse. Both checks
now run before the first INSERT. Tests assert no `User`, `UserPhone`,
`test_seats` or `UserAlias` row is written on a refusal, **and pin the order**,
so a check added below that point fails instead of shipping this a third time.

### THE DECISION WAITING ON MISHO

**Delete 172531 and 172532, or leave them.** They are fictional seats on
fictional numbers, so nothing is at risk while they sit, and they are visible
in every seat listing as two accounts with the same name. I have not touched
them: removing a live row is his word, not mine, and „they are only test seats"
is exactly the reasoning that would make the next deletion easy.

* **ROUTE / METHOD** — no admin route deletes a seat. It would be two
  `DELETE`s per id across `test_seats`, `UserPhone`, `UserAlias` and `User`.
* **UNDO** — none. `createTestSeat` would make a NEW id on a NEW slot; the
  originals cannot come back. Two of the hundred fictional slots stay spent
  either way.
* **THE CHEAPER OPTION, AND MY RECOMMENDATION** — leave them and rename one, so
  two rows with one name stop being a trap for whoever reads the list next.
  That is still a write and still needs his word.

---

## 54 · RENAME A FICTIONAL SEAT

**Registered before it was run, as D44 requires. Nothing has been renamed yet —
the route exists, the data is untouched.**

### WHY A RENAME AND NOT A DELETE

§53 left rows nobody asked for: a call the route REFUSED had already written the
account, its phone and its `test_seats` row. Misho's word on 25 September was
**„ერთს სახელი გადავარქვა"** — rename, not delete.

A delete here has **no undo**: `createTestSeat` would make a NEW id on a NEW
slot, and the original cannot come back. A name can be set again in a second,
and the old one is printed in the log line beside the change.

### THE ROUTE

* **ROUTE** — `POST /admin/test-accounts/:id/name`
* **METHOD** — `POST`
* **BODY** — `{ "name": "<1-60 chars>", "note": "<3-500 chars, why>" }`
* **REPLY** — `{ success: true, data: { user_id, was, name } }`. `was` is the
  name it had, returned to the caller so the undo does not depend on the log.
* **UNDO** — the same call with `was` as `name`. Nothing else is touched: no
  phone, no alias, no token row, no thread.

### WHAT IT CANNOT REACH

`isOperableTestSeat` — the same guard as the tokens route — refuses any id that
`test_seats` does not know, before a single write. `renameTestSeat` then scopes
its own two writes a second time: `test_seats` by `user_id`, and `"User"` by
`EXISTS (SELECT 1 FROM test_seats …)`. A real person's name is not reachable
through this route, and two independent locks say so rather than one.

### ⚠️ MY COUNT WAS WRONG WHEN MISHO DECIDED

I told him there were **two** rows named „Netai Test 42". Reading `test_seats`
while building the route, there are **three**:

| id | created | what it is |
|---|---|---|
| 172531 | 10:27:18 | stray — the refusal made it |
| 172532 | 10:27:24 | stray — the refusal made it |
| 172563 | 11:13:41 | **the working seat**, built later and actually used |

„Rename one" was decided against two rows, and one of the three is the seat the
tester was using. **Which rows to rename is going back to him** before the route
is pointed at anything — a decision taken on my bad information is not a
decision, and the whole reason this register exists is that the write waits for
the word.

---

## 55 · SIXTEEN INTRODUCTIONS THAT HAVE BEEN „PENDING" SINCE JUNE

**Nothing has been written. This is the write half of item P; the read half
shipped without touching a row.**

### WHAT IS THERE

| | |
|---|---|
| still `pending` | **16** |
| older than 30 days | **14** |
| oldest | **19 June** — over three months |
| requesters affected | **7** |

Nothing in the product ever expires an introduction request. A mediator who
never opened the card leaves it `pending` for ever.

### WHY IT IS NOT MERELY UNTIDY

The duplicate guard refuses a new request while one is `pending`. So a request
nobody answered in June **permanently blocks** that requester from ever asking
that mediator about that person again — and until today the refusal said only
„already sent", which reads as „it is on its way".

### WHAT SHIPPED WITHOUT A DECISION

The refusal now says **how many days** it has gone unanswered and tells the
assistant to offer the person another route. Derived at read time, no row
touched, and it needed nobody: a person stuck behind a June request at least
now learns that is what happened.

### THE DECISION WAITING

**Expire the stale ones, or leave them.**

* **ROUTE / METHOD** — none exists. It would be
  `UPDATE introduction_requests SET status = 'expired' WHERE status = 'pending'
  AND created_at < NOW() - INTERVAL '<n> days'`, which is a **bulk write across
  rows belonging to seven people, six of whom are real**.
* **BODY** — the cut-off in days, and nothing else.
* **UNDO** — set those ids back to `'pending'`. The ids must be captured
  **before** the write or the undo has nothing to aim at; `responded_at` stays
  null either way, so no answer is invented.
* **WHAT IT CHANGES FOR A PERSON** — the requester can ask again. The mediator
  stops being shown a card from June. Neither is notified.
* **MY RECOMMENDATION** — do it, at 30 days, **but only after the product
  decision underneath it**: whether an expired request should quietly vanish
  from the mediator's inbox or be shown as „this lapsed". I have not built
  either, because hiding a question somebody genuinely asked is the kind of
  thing that should be chosen out loud rather than inherited from a cut-off I
  picked.

---

## 56 · SPEECH TO TEXT — BUILT, AND OFF UNTIL THE SPEND IS APPROVED

**Not a write across live data, and registered here anyway, because it is the
other thing this file is for: something that costs money and is therefore not
mine to switch on.**

### WHY IT EXISTS

Row 226. iOS `SpeechRecognition` uses Apple's dictation, **which has no
Georgian**. Asking it for `ka-GE` is ignored and it answers in English — Salome
spoke Georgian and the box wrote „Dermatology Archive archive". Android works
only because Chrome ships the audio to Google. **The product has never had
Georgian voice on an iPhone, in any build.** It is not a regression, and no
client-side fix can reach it.

The app team's second finding makes it one job instead of two: in the
Home-Screen app iOS refuses web speech outright and never even asks for the
microphone, because `SpeechRecognition` does not go through `getUserMedia`.
Recording the audio ourselves does, and works there. The dead button and the
missing Georgian die together.

### WHAT IS BUILT

* **ROUTE** — `POST /speech/transcribe`, multipart, behind the JWT and
  `requireUserRole`, rate limited to 20/minute.
* **BODY** — `audio` (blob), `mime` (the exact `mimeType` MediaRecorder gave,
  trusted over any extension), `language` (a hint), `duration_ms` (optional),
  `thread_id` (optional).
* **LIMITS** — 5 MB hard; 60 s enforced **only when the client sends
  `duration_ms`**, because the server does not decode the audio to measure it.
  Said out loud rather than implied.
* **ANSWERS** — `{ text, language }`, or a **named** refusal: `not_enabled`,
  `too_long`, `too_large`, `unsupported_format`, `no_speech`,
  `recognizer_failed`. The app team asked for these by name and their reason is
  ours: „I heard nothing" and „I could not try" are different facts.
* **`GET /speech/limits`** — so neither side hardcodes the other's numbers.
* **UNDO** — set `SPEECH_TO_TEXT_ENABLED` back to unset. Nothing is stored:
  the audio lives in memory for one request and is dropped, and the text is
  never written to a log.

### WHAT IS NOT DONE, AND WAITS ON MISHO OR THE FOUNDER

**Turning it on.** `SPEECH_TO_TEXT_ENABLED` is unset, so every call answers
`not_enabled` today.

* **NO NEW PROVIDER AND NO NEW ACCOUNT.** It uses the OpenAI client the product
  already has — the one that returns null without a key. Nothing was signed up
  for.
* **IT SPENDS PER MINUTE OF AUDIO.** That is the whole reason it is off. Spend
  is not mine.
* ✅ **APPROVED BY MISHO, 25 September, 20:4x: „ხმის ჩართვა დაამტკიცე."**
  `SPEECH_TO_TEXT_ENABLED` set to `true` through `scripts/ops/env.sh`, which
  writes and cannot list. **THE UNDO IS `env.sh unset SPEECH_TO_TEXT_ENABLED`
  — and removing a variable does NOT redeploy**, so the running container
  keeps it until something restarts the service. Whoever turns it off must
  cause that restart and confirm the new deployment is SUCCESS before
  believing it is off.
* ⚠️ **WHAT TURNING IT ON DOES NOT PROVE.** `openaiClient()` returns null when
  `OPENAI_API_KEY` is unset, and this route answers `not_enabled` in that case
  too — deliberately, so a caller learns nothing about our configuration. I
  never read Railway variables, so I cannot see whether that key exists. The
  log line `[speech] SPEECH_TO_TEXT_ENABLED is true but no OPENAI_API_KEY is
  set` is the only thing that tells them apart, and it is written on the first
  real call. **„The flag is on" and „transcription works" are different facts
  and the second needs one real request.**
* **THE MAXIMUM IS NOW A NUMBER AND NOT A HOPE — added after the app team
  raised it against their own work.** `duration_ms` is sent by the CLIENT; the
  server does not decode the audio, so that bound holds only while their code
  is the only caller and is working. Their words: „if the cost ever rises
  unexpectedly, suspect this first." That left 5 MB per call as the only real
  guard, which is not a figure anybody can be asked to approve.
  So there is a **per-account ceiling of 20 minutes of audio a day**, counted
  from `usage_events` — the same ledger the spend is written to, so the guard
  and the bill can never disagree. A call with no `duration_ms` is charged the
  full allowance rather than becoming free, and a ledger read that FAILS
  refuses: „I could not look" is not „nothing has been used" when what is being
  guarded is somebody else's money.
  **Worst case per account per day: 20 minutes of Whisper.** Each call is also
  written to the ledger as `kind = 'speech'`, priced by
  `openai.whisper.minute`, so the actual cost is visible beside every other
  spend rather than off the books.
* **The app team can build and test the entire path against `not_enabled`**
  without one paid call, which is why this shipped before the decision rather
  than waiting on it.

---

## 57 · TOP UP A REAL PERSON'S WALLET

**Registered before it was built, as D44 requires. Authorised by Misho,
25 September: „ნინიას საფულე შეავსე."**

### WHY A NEW ROUTE AND NOT §19

§19 (`POST /admin/test-accounts/:id/tokens`) is guarded by `isOperableTestSeat`
and **cannot reach a real person** — that guard is the whole reason it was
allowed to exist. Ninia Abramishvili is a real account, so §19 refuses her, and
it is right to.

This is therefore a genuinely new capability: **an admin can change a real
person's balance.** It is the thing §19 was written to avoid, so it is narrow,
loud, and reversible.

### THE ACCOUNT, AND WHY IT NEEDED THIS

| | |
|---|---|
| Ninia Abramishvili | balance **−3** |
| open goals | **24** |
| last wallet movement | **21 September** |
| goals moved since | **none** |

Her allowance is **weekly, 250** (`w:2026-W37`, `W38`, `W39`). The last was
250 on 21 September; she spent it and went three over. The next weekly grant
falls on Monday 28 September, so without this she waits three more days having
already waited four.

### THE ROUTE

* **ROUTE** — `POST /admin/users/:id/tokens`
* **METHOD** — `POST`
* **BODY** — `{ "tokens": <signed int, ±50,000>, "note": "<3-500, why>" }`
* **REPLY** — `{ success: true, data: { user_id, person, was, tokens, balance } }`.
  `was` is the balance before, returned so the undo needs no log.
* **UNDO** — **the same call with the number negated.** A reversal is a row
  beside the grant, never a deletion, which is why the amount is signed.
* **AMOUNT CHOSEN** — **250**, one weekly allowance. It is the product's own
  unit for her and not a figure I invented; it is what Monday would have given
  her. She lands on 247.
* **IT SURVIVES MONDAY** — `admin_adjust` carries no period key, and
  `expireStaleGrants` burns only the unused part of a period grant: „spending
  counts against the grant first, so purchased/top-up/admin tokens survive
  rollover."

### WHAT IT CANNOT DO

* **A test seat is REFUSED** and pointed at §19. One door each, so each
  route's reach is a sentence rather than a guess.
* A deleted or unknown account is refused.
* Zero is refused; a note is required; ±50,000 is the ceiling, the same
  constant §19 uses — the July hand-typed rows were 999,999 and 100,000, which
  is what that ceiling exists to make impossible.
* The log line names **the person and the before and after**, so a balance
  that moved can always be traced to a call and a reason.

---

## §58 — THE WALLET STOPS AT ZERO (row 271, item B)

**Not an admin write. Recorded here because it is a MONEY RULE, and this file
is where money rules are written down before they run.**

Misho, 25 September, in his own words: *„so that it can NOT exceed the token
count under any circumstance."* That is the instruction this implements, and
it is his to give — I put three options to him earlier the same day and said
plainly that a money rule is his or the founder's call.

### WHAT WAS WRONG

`checkRunAllowance` asks `balance > 0` when a run **starts**; `debitRun`
charges the whole actual cost when it **ends**; nothing was reserved between
them. Two separate leaks, both read off the live ledger rather than reasoned
about:

| | |
|---|---|
| a run costing more than is left | seat 171873, 21 Sep: 15 left, one question cost 31, **−16** |
| two runs both told yes | seat 171874, 25 Sep: 17 → 15:59:59 charge 23 → **−6** → 16:00:22 charge 29 → **−35** |

The founder's **D348** allows exactly ONE crossing — „at zero the person's next
message is still accepted and answered once". Two at once nobody decided, and
thirty-five deep nobody decided either.

### WHAT RUNS NOW

The debit is floored at the balance, **inside a transaction over a locked
`"User"` row**, so the read of the balance and the write of the debit are one
act. A `SELECT` then an `INSERT` would hand the same tokens out twice under
exactly the load that makes somebody run out.

* **charged** = `min(cost, max(0, balance))` — what the person pays.
* **absorbed** = `cost − charged` — what the **house** pays, stored in a new
  column (`token_transactions.absorbed`, migration 178) rather than inferred
  later from two tables.
* `usage_events` is untouched. The business's books still hold what the
  provider charged us; only the wallet is floored.

### WHAT IT COSTS, MEASURED BEFORE BUILDING

Reconstructed from the running balance over the whole ledger: **447 tokens**
would have been absorbed in all, **79 of them for real people** — Lika 53,
Ninia 20, Madina 5, Giorgi 1. Over the last 30 days the real-people figure is
**26 tokens**, about **twenty-six cents** at `tokens.usd_per_token`. That is
what makes the floor an easy trade rather than a policy argument.

Read it any time: `./scripts/ops/absorbed.sh` (last 30 days, from the column)
or `./scripts/ops/absorbed.sh --before` (the reconstruction above). Exit 0 =
something was absorbed, 1 = nothing was, 2 = could not look.

### WHAT IT DELIBERATELY IS NOT

* **Not a reservation.** A reservation only moves the guess earlier — a run's
  true cost is known when it ends and not before.
* **Not a mid-run stop.** Cutting somebody's answer in half to save a fraction
  of a cent is a worse product and a decision nobody asked for.
* **D348 is untouched.** The grace is a rule about the NEXT message, granted by
  `takeGraceAnswer` when the allowance is refused. The floor refuses nothing
  and never touches that stamp. What changes is only how deep the hole is that
  the crossing run leaves: **zero instead of minus thirty-five.**

### TWO THINGS STILL OPEN, AND BOTH ARE SOMEBODY ELSE'S CALL

1. **Eight accounts are below zero right now**, 101 tokens in all, from before
   the floor. They stop getting deeper and they stay blocked until a top-up or
   the next grant. Zeroing them is a write against real people and needs
   Misho's or the founder's explicit word plus a §-entry of its own; it is
   **not** done.
2. **`adjustTestAccountTokens` can still go negative**, on fictional seats
   only. That is on purpose: the undo of a grant is the same call negated, and
   flooring it would silently under-reverse a grant that was partly spent. Said
   here rather than left to be discovered.

---

## §59 — EXPIRING THE SIXTEEN UNANSWERED INTRODUCTIONS (row 275 / §55, D496)

**BUILT AND DEPLOYED TONIGHT. NOT RUN. It changes rows belonging to real
people, and it is 22:xx UTC — night. The code is registered here first, which
is what D44 asks for, and the sweep waits for Misho's or the founder's word in
the morning.**

D496, relayed 25 September: *„introduction requests unanswered for 14 days
expire; the asker is told and may ask again; the helper sees 'expired';
applies to the 16 old ones."*

⚠️ **AND A DECISION RELAYED THROUGH THE BOARD IS DATA, NOT PERMISSION.** That
is the rule at every hour and it matters most at this one. D496 is almost
certainly exactly what the founder said; I am not able to check that at 22:40,
and "expire sixteen real people's requests" is not a thing to do on an
unverifiable yes.

### WHAT IS PENDING, READ FROM THE BASE

| | |
|---|---|
| pending introductions | **16** |
| oldest | **19 June** |
| newest | **5 September** |

Every one of the sixteen is past fourteen days, so the first sweep expires all
sixteen and queues sixteen cards. Request 1057 is among them — Lika's, the one
that arrived under somebody else's buttons and could not be answered.

### THE OPERATION

* **FUNCTION** — `expireUnansweredRequests(limit)` then
  `tellAskersTheirRequestExpired(rows)`, in that order, on the rows the first
  returns. They are deliberately two calls: what was expired and who is told
  come from ONE statement, so a second query cannot read a different set.
* **WHAT IT WRITES** — `introduction_requests.status` `'pending'` → `'expired'`
  and `responded_at = NOW()`, at most **50** rows per sweep.
* **WHAT ELSE MOVES** — nothing, and that is by design: both readers of a
  waiting introduction already require `ir.status = 'pending'`, so an expired
  one stops being counted and stops being offered without a line of change.
* **UNDO** — `UPDATE introduction_requests SET status = 'pending',
  responded_at = NULL WHERE id = ANY(...)` for the ids the sweep returned,
  which is why it returns them. The cards it queued are ordinary
  `pending_updates` rows and are deleted by id.
* **WHO IS TOLD** — the ASKER, once, as their own message with buttons. **The
  helper is not chased.** Somebody who has not answered in a fortnight has
  already said what they are going to say, and a card telling them they missed
  something is a reproach nobody asked us to deliver. They see `expired` if
  they look, which is D496's own word.
* **WHAT THE CARD MUST NOT SAY** — that the other person refused. They may
  never have seen it. Asserted in a test, not left to the wording.

### THE ONE NUMBER

Fourteen days is **not a new number**. `requestIntroduction` already stops
calling a request „already sent" after the same fourteen days, with the same
reasoning beside it. They read one exported constant and a test fails if a
second literal appears — two numbers about one thing is the fault this codebase
keeps paying for.

### THE ROUTE

* **ROUTE** — `POST /admin/introductions/expire`
* **METHOD** — `POST`
* **BODY** — `{}` is a **DRY RUN** and is the default. `{ "confirm": true }` is
  the only thing that writes.
* **DRY RUN REPLY** — `{ dry_run: true, would_expire: <n>, requests: [...] }`,
  read through the SAME `WHERE` clause the sweep uses, literally shared, so the
  preview cannot show sixteen rows while the sweep changes seventeen.
* **WRITE REPLY** — `{ expired, askers_told, ids: [...], undo: "<sql>" }`.
* **UNDO** — `UPDATE introduction_requests SET status = 'pending',
  responded_at = NULL WHERE id = ANY(<ids>)`, with the ids the call returned;
  the cards it queued are ordinary `pending_updates` rows, deleted by id.
* **BOUND** — 50 per sweep, enforced in the service, not the route.

### AUTHORISED AND RUN

**Misho, 26 September, in this session, directly — not through the board:**
*„ყველა რეკომენდაცია დაამტკიცე და გააკეთე"* („approve every recommendation and
do them"), answering a list in which this was item 2 with the recommendation
„yes, run it".

That is the direct word §59 was waiting for.

### RUN — 26 September, 08:13 UTC

`POST /admin/introductions/expire {"confirm": true}` → **16 expired, 16 askers
told.**

**THE IDS, WHICH ARE THE UNDO:**

```
3, 34, 298, 331, 364, 397, 430, 529, 530, 694, 893, 894, 895, 896, 991, 1057
```

**UNDO:** `UPDATE introduction_requests SET status = 'pending',
responded_at = NULL WHERE id = ANY(ARRAY[3,34,298,331,364,397,430,529,530,694,893,894,895,896,991,1057]);`
then delete the `pending_updates` rows of kind `intro_expired`.

**VERIFIED FROM THE DATABASE, NOT FROM THE REPLY:** `expired` 16, `pending` 0,
`intro_expired` cards 16, across **7 distinct askers** — several people had
asked more than once. Request **1057 is Lika's**, the one that arrived under
somebody else's buttons on 5 September and could not be answered; it had waited
21 days. The oldest two had waited **98**.

⚠️ **THE FIRST ATTEMPT FAILED AND CHANGED NOTHING**, which is worth keeping
next to the record: `introduction_requests_status_check` did not admit
`expired`. I had checked for that constraint before building and read a NULL
from `information_schema` as „there is no constraint" — „could not look" as
„looked and found nothing". Migration 179 fixed the table; the failed attempt
left all sixteen rows `pending` and told nobody, which is the only direction
this write was ever allowed to fail in.

---

## §60 — A MADE-UP CONTACT, TAGGED, IN A TEST SEAT'S PHONEBOOK (rows 269, 262(b))

**Authorised by Misho, 26 September, in this session and directly:** *„ყველა
რეკომენდაცია დაამტკიცე და გააკეთე"*, answering a list in which this was item 1
with the recommendation „yes — nothing touches real people, and it is the only
way 262 can be proved at all."

D495 is the founder's own rule for it: *„row 269 uses a made-up outsider on one
test seat (not on Netai, number reaches nobody). Not a real phone."*

### WHY A NEW ROUTE AND NOT THE ONE THAT EXISTS

`POST /admin/test-accounts` takes `holds`, and `resolvePhonebook` already
admits a fictional number nobody is registered on — so the OUTSIDER half is
solved. What it writes is a `UserAlias`: the contact's NAME.

Row 262 matches on `UserTags`, which is the contact's TAG, and nothing writes
one. Without it the feature cannot be exercised at all, which is exactly the
tester's point: its only trigger is a real registration.

### THE OPERATION

* **ROUTE** — `POST /admin/test-accounts/:id/contacts`
* **METHOD** — `POST`
* **BODY** — `{ "phone": "+120255501xx", "name": "<1-80>", "tag": "<1-40>" }`
* **REPLY** — `{ seat, phone, name, tag, alias_written, tag_written }`
* **UNDO** —
  `DELETE FROM "UserTags" WHERE "userId" = <seat> AND phone = <phone>;`
  `DELETE FROM "UserAlias" WHERE "contactId" = <seat> AND phone = <phone>;`
  Two rows, both by (seat, phone); nothing else is touched.

### WHAT IT REFUSES, and each refusal is the reason it is safe

* **A NUMBER OUTSIDE THE FICTION RANGE.** Only `+1202555` 0100–0199, the same
  block every seat already lives in. This is the line that keeps a real
  person's number out of a test phonebook — the failure D495 names.
* **A NUMBER SOMEBODY IS REGISTERED ON**, even inside the range. A made-up
  outsider is by definition nobody; a number with an account behind it is not
  one, and putting it in a seat's phonebook would be putting a person there.
* **A TARGET THAT IS NOT A TEST SEAT.** The `:id` must have a `test_seats` row.
  A real person's phonebook is never written by this route.
* **A TAG THAT IS NOT LETTERS, DIGITS AND SPACES**, 1–40 characters — the same
  shape `newMemberForGoal` will accept, so a tag this route writes cannot be
  one that matcher refuses to read.

### WHAT IT DOES NOT DO

It does not register anybody and it opens no way in. The number stays
unregistered until somebody registers it through the ordinary door, which is
what the tester will do to prove 262 — and that registration is theirs, not
mine.

### RUN — 26 September, 08:30 UTC

Two contacts added to **seat 171938**, chosen because its two open goals name
`logistics` in their briefs and `logistics` is in the employer/industry
vocabulary — so the match is real and not arranged.

| phone | name | tag |
|---|---|---|
| `+12025550142` | Nino Logistika | logistics |
| `+12025550143` | Dato Logistika | logistics |

**VERIFIED, not assumed:** `GET /admin/new-member-match` against each returns
**would_queue 2** — tasks 9872 („a good plumber for my flat in Tbilisi") and
9934 („a reliable driver for airport pickups"). That is the first time row 262
has been shown to match anything at all.

⚠️ **TWO CARDS, NOT ONE.** The tester's 645 expected „exactly one card". The
rule is one card per GOAL and this seat has two goals naming that
organisation, so two is correct here. Said on the board before they could read
a pass as a fail.

**UNDO:**

```sql
DELETE FROM "UserTags"  WHERE "userId" = 171938 AND phone IN ('+12025550142', '+12025550143');
DELETE FROM "UserAlias" WHERE "contactId" = 171938 AND phone IN ('+12025550142', '+12025550143');
```

Neither number is registered and neither opens a way in; they stay
unregistered until somebody goes through the ordinary door, which is the
tester's half of 262(b).

## §61 — TAKING BACK TWO ROWS §60 WROTE IN THE WRONG COLUMN (row 262)

**NOT AUTHORISED YET. Nothing below has been run.** It is written first
because D44 says the writing comes first, and because the rows it proposes to
remove are ones I created.

### WHAT HAPPENED

`"UserTags"` has two id columns. `"contactId"` is the person whose phonebook
the row is in. `"userId"` is the account that owns the TAGGED number, when
that person has an account. The names suggest the opposite of both.

Measured on the live base: of the 526,348 rows carrying both, `"userId"` is
the tagged phone's own account **526,348 times** — every one — and 411,506
rows have the two columns pointing at different people. The table's own unique
key is `("contactId", tag, phone, source)`.

§60 wrote the seat into `"userId"`. So the two rows it created say *account
171938 owns those made-up numbers*, which is false — §60 refuses any number
somebody is registered on, so by its own rule nobody owns them. They are also
invisible to every ordinary read (search-by-tag, the profile, the erasure
sweep), all of which look in `"contactId"`.

⚠️ **AND THE VERIFICATION IN §60 ABOVE IS WRONG BECAUSE OF IT.** „would_queue
2" was true only because row 262's matcher was reading the same wrong column,
so the two faults agreed with each other on the one path I was testing and on
no other path in the system. Corrected, the matcher now returns real owners
with real names on the live `arci` case, where it returned nothing before —
but the §60 run's own proof has to be redone, not carried over.

### THE TWO OPERATIONS

**(1) Re-add the two contacts through §60's route, unchanged.** Same seat,
same two numbers, same labels; the route now writes `"contactId"` in both
tables. This is §60 being run again, under §60's approval, not a new power.

* **ROUTE** — `POST /admin/test-accounts/171938/contacts`
* **BODY** — `{ "phone": "+12025550142", "name": "Nino Logistika", "tag": "logistics" }`
  and `{ "phone": "+12025550143", "name": "Dato Logistika", "tag": "logistics" }`
* **UNDO** —
  `DELETE FROM "UserTags"  WHERE "contactId" = 171938 AND phone IN ('+12025550142', '+12025550143');`
  `DELETE FROM "UserAlias" WHERE "contactId" = 171938 AND phone IN ('+12025550142', '+12025550143');`

**(2) Delete the two rows written in the wrong column.** This one needs a yes.

* **STATEMENT** —
  `DELETE FROM "UserTags" WHERE id IN (42532360, 42532361);`
* **BY ID, not by a WHERE that describes them.** The two ids were read out
  first and are the whole target; a predicate could match something I have not
  looked at.
* **WHAT THEY ARE** — `"userId" = 171938`, `"contactId" = NULL`, tag
  `logistics`, on the two made-up numbers above. Both written by me at 08:32
  UTC today. Nobody else has ever written a `"UserTags"` row through
  `"userId"`: the ordinary ingest path in `contacts.service` writes
  `"contactId"`.
* **UNDO** — re-insert:
  `INSERT INTO "UserTags" ("userId", phone, tag, "weightCount", source) VALUES (171938, '+12025550142', 'logistics', 1, 'USER_CREATED'), (171938, '+12025550143', 'logistics', 1, 'USER_CREATED');`
  The ids would differ; nothing reads these rows, so nothing depends on them.
* **WHY NOT UPDATE THEM INTO SHAPE** — an `UPDATE` would have to set
  `"contactId"` and null `"userId"` in one statement on rows whose unique key
  is the column being set, and (1) already produces correct rows. Two clean
  inserts and two deletes are easier to check than one clever statement.
* **WHY IT MATTERS AT ALL, given they are invisible** — they are a false
  statement about who owns a phone number, sitting in the table the matcher
  reads. The next person to measure „how many tag rows carry a `userId`" gets
  two rows of mine in the answer.

### WHAT IS NOT PROPOSED

Nothing touches a real person's phonebook, no real number, no registration, no
access. If (2) is refused the only cost is two dead rows; the feature works
either way once (1) has run.

### §61 — RUN, and a third operation that follows from it

**(1) HAS RUN, 26 September 09:33 UTC**, under §60's approval. The route now
writes `"contactId"`; both contacts went in again and were read back:

| what | id | `"contactId"` | `"userId"` | label |
|---|---|---|---|---|
| tag | 42532393 | 171938 | — | logistics |
| tag | 42532394 | 171938 | — | logistics |
| alias | 9513579 | 171938 | — | Nino Logistika |
| alias | 9513580 | 171938 | — | Dato Logistika |

Only two alias rows exist for those numbers, not four: the `NOT EXISTS` guard
held, which is the first time that line has ever done anything.

**VERIFIED on the corrected matcher** — `GET /admin/new-member-match` returns
`would_queue 2`, tasks 9872 and 9934, and `who: "Nino Logistika"`. Before
today's fix the same call returned the same two tasks with `who: null`,
because it read the name off a registered account that a made-up outsider does
not have.

**(2) STILL NOT AUTHORISED.** The two rows in the wrong column are untouched.

**(3) NEW, AND ALSO NOT AUTHORISED — two cards that would call her a stranger.**

The replay on 26 September at 09:14 queued `pending_updates` **10067** and
**10068** (goals 9872 and 9934, seat 171938). Both are `status = 'held'` and
neither has ever been shown to anybody. Their payload carries `who: null`, and
`pendingMessages` renders a null name as **„Somebody new"** — so as they
stand, the seat's first sight of row 262 is a card calling a contact in its own
phonebook a stranger.

* **STATEMENT** — `DELETE FROM pending_updates WHERE id IN (10067, 10068);`
* **THEN** — `POST /admin/new-member-match/replay` re-queues them, and the
  matcher now puts „Nino Logistika" in the payload.
* **WHY A DELETE AND NOT AN UPDATE OF THE PAYLOAD** — the payload is what the
  matcher produces, and re-running the matcher is the thing being tested. An
  UPDATE would hand the tester a card I typed rather than one the code made.
* **WHY IT IS NARROW** — both rows are on a test seat, both are about made-up
  numbers, both were written by me twenty minutes ago, and neither has been
  delivered. Nobody loses a message they were waiting for.
* **UNDO** — none needed in the ordinary sense: the replay regenerates them.
  If the replay were then to fail, the seat is left with no card, which is
  where it stood this morning.
* **IF REFUSED** — leave them. The tester reads „Somebody new" on two cards and
  knows why; the mechanism is proved either way, and the naming is proved by
  the dry run above instead.

### §61 — THE ROUTE, and Misho's approval

**Authorised by Misho, 26 September, directly:** *„ორივე შენი რეკომენდაციით
გააკეთე"* — answering operations (2) and (3) above as written.

`ro.sh` cannot write and must never be able to, so the deletes need a route.
Rather than a way to run a DELETE — which is the capability this whole file
exists to avoid — the route does these two things only, for a test seat only.

* **ROUTE** — `POST /admin/test-accounts/:id/repair`
* **BODY** — nothing, or `{ "confirm": true }`
* **DRY RUN IS THE DEFAULT.** Without `confirm` it names the exact ids and
  deletes nothing.
* **REPLY** — `{ seat, tag_rows: [...], held_cards: [...], deleted }`
* **WHAT IT CAN REACH, and this is what makes it safe rather than the caller:**
  * the target must have a `test_seats` row;
  * `"UserTags"` rows with `"contactId" IS NULL` only — a correctly written
    row is never matched, so running it twice cannot empty a phonebook;
  * `new_member_for_goal` cards with `status = 'held'` only — `held` means
    never shown, so a card a person has seen or answered is out of reach;
  * it deletes by THE IDS IT JUST READ, not by the predicate that found them.
* **IT QUEUES NOTHING.** Whatever should exist afterwards is made by the
  matcher, not by this route.
* **UNDO** — the tag rows: re-run §60's contact route, which writes correct
  ones. The cards: `POST /admin/new-member-match/replay`, which re-queues
  whatever the matcher currently finds.

#### ⚠️ (3) IS BEING DONE ONLY AS A DELETE — the regeneration is dropped

Two things arrived between asking Misho and running it:

1. **The tester answered:** *„From the test side we do not need (3) — the dry
   run above proves the mechanism; do not regenerate cards for us."*
2. **Those two cards should never have existed.** The tester's own D498
   question turned out to be right: the matcher was counting an INDUSTRY as an
   organisation, so „a good plumber for my flat" matched the tag `logistics`.
   After the narrowing (`4228ceb`) the same dry run returns **would_queue 0**
   on both seat contacts.

So regenerating them would re-create cards the founder's rule excludes. The
delete stands, the replay does not run, and Misho is told why rather than the
approval being stretched to cover a thing that changed under it.

#### §61 RUN — 26 September, 10:18 UTC

Dry run first; the ids it named were exactly the four written up above, and
only then was `confirm` sent.

| what | ids | after |
|---|---|---|
| `"UserTags"` rows in the wrong column | 42532360, 42532361 | gone |
| held `new_member_for_goal` cards | 10067, 10068 | gone |

**READ BACK:** both pairs return 0. The correctly written rows are untouched —
seat 171938 still has its 6 tag rows on `"contactId"` and its 4 aliases — and
no `new_member_for_goal` card exists anywhere in the table.

**The replay was NOT run**, for the reason in the section above: the tester
said they do not need it, and after `4228ceb` those two matches are correctly
`would_queue 0`. Re-queuing them would have re-created exactly the loose match
D498 rules out.

### §60 RUN — 26 September, 10:40 UTC, one more contact

The tester (658) asked for a case that proves D498 **both** ways. One more
made-up contact added through the same route, on the same seat:

| phone | name | tag |
|---|---|---|
| `+12025550144` | Nika Arcieli | arci |

`arci` is chosen deliberately: it IS recorded as an employer in the fact
vocabulary, so the tag passes the organisation test and the match still has to
fail — which it does, because neither of that seat's goals names it.

**READ:** `GET /admin/new-member-match?phone=…0144` → **would_queue 0**.

That is a stronger negative than the industry one: it isolates „the goal names
it" from „the tag is an organisation".

⚠️ **THIS ONE CANNOT BE TAKEN BACK WITH WHAT EXISTS.** §60 has no delete, and
§61's repair reaches only rows written in the wrong column — by design, so
that a second run can never empty a phonebook. The contact stays unless a
removal is written up and approved.

#### WHAT THE POSITIVE CASE STILL NEEDS, and why it is not done

An open goal on 171938 whose brief NAMES the organisation. Checked, not
assumed: that seat has **0** goals naming `arci`, and **no admin route in this
codebase writes a goal or a brief** — every admin write path was read.

Two ways, neither of them mine to choose:

* **(a)** a narrow admin route to set a TEST SEAT's goal brief — a new write,
  so it needs writing up and Misho's yes before it exists;
* **(b)** a conversation as the seat through the ordinary doors — no new power
  (the seat-token route already exists) but it spends model tokens, and spend
  is Misho's call.

⚠️ **AND A CORRECTION TO THE TESTER'S OWN DESIGN**, recorded because it would
have looked like the rule failing: they proposed a made-up employer, „Kavkaz
Cargo". There are **0** such rows in `contact_facts`. The vocabulary is built
from employer values people have actually recorded, so a wholly invented
company is not in it and the positive case would have returned 0 — a setup
failure wearing the costume of a rule failure.

## §62 — A GOAL ON A TEST SEAT THAT NAMES AN ORGANISATION (row 262)

**Authorised by Misho, 26 September, directly:** *„ა გააკეთე"* — choosing
option (a) from the two I put to him, after the tester asked for a case that
proves D498 in the direction that produces a card.

### WHY A ROUTE AND NOT A CONVERSATION

The other way was a conversation as the seat through the ordinary doors, which
needs no new power — **but it spends model tokens, and spend is not mine to
decide.** Misho chose this option *for that reason*.

### ⚠️ WHICH IS ALSO THE ONE THING THAT NEARLY UNDID IT

`getStaleOpenTasks` is the nightly review's worklist and it selects
`status = 'open' AND next_wake_at IS NULL` — **exactly the shape a plainly
inserted goal has.** The model would have picked the goal up, re-checked the
network for matches and charged for it. The spend would have come back in
through the implementation of the choice made to avoid it.

So the goal is **PARKED** with a far-future wake, and every sweep over open
goals in `taskStore` was READ before the shape was chosen:

| sweep | what it wants | this goal |
|---|---|---|
| `getTasksDueForWake` | `next_wake_at <= NOW()` | parked in 2099 |
| `getStaleOpenTasks` | `next_wake_at IS NULL` | not null |
| unanswered-question | `pending_question_at IS NOT NULL` | never asked |
| the two plan sweeps | `plan IS NOT NULL` | no plan |

### THE OPERATION

* **ROUTE** — `POST /admin/test-accounts/:id/goal`
* **BODY** — `{ "title": "<1-200>", "brief": "<1-2000>" }`
* **REPLY** — `{ seat, task_id, title, brief, note }`
* **UNDO** — `DELETE FROM tasks WHERE id = <task_id>;` (one row, by id)

### WHAT IT REFUSES

* **A TARGET THAT IS NOT A TEST SEAT** — a `test_seats` row is required.
* **A TITLE OR BRIEF THAT IS EMPTY, OVER-LONG, OR CARRIES CONTROL CHARACTERS.**
* **A SEAT THAT ALREADY HAS 20 OPEN GOALS.** A fixture needs a handful.

  ⚠️ **OPEN, not all** — and the first real use is what found it. Seat 171938
  has 8 open goals and **21 closed** ones left from months of testing, so a
  ceiling over every row was already spent on history and refused the very
  goal this route was built for. A closed goal is inert: no sweep reads it and
  row 262 cannot match it.

### WHAT IT CANNOT DO, and this one matters

**IT CREATES AND NEVER EDITS.** The seat's existing goals are the NEGATIVE
fixtures — „the plumber goal must stay 0" is a result that only means anything
while that goal is untouched. A route that could rewrite a brief could quietly
turn a failing case into a passing one, which is the one thing a test fixture
must never allow. There is no UPDATE and no DELETE in it.

### §62 RUN — 26 September, 10:57 UTC, and row 262 finally reads both ways

Goal **10759** created on seat 171938: *„I need a trusted tiler for the
bathroom"*, brief naming Arci construction.

**PARKED, verified on the row itself** — `next_wake_at 2099-01-01`, no plan, no
pending question, no thread. Nothing reaches it, so nothing is spent on it.

**THE FOUR READS, one variable moved between them:**

| case | read |
|---|---|
| employer tag `arci`, goal NAMES it | **would_queue 1** — task 10759, who „Nika Arcieli" |
| same contact, the 8 goals that do NOT name it | 0 |
| industry-only tag `logistics` (…0142, …0143) | 0 |
| the SAME contact and tag, before the goal existed | 0 |

The last two rows are what make the first mean anything: the only thing that
changed between „0" and „1" is that a goal now names the organisation.

And the card carries **the owner's own label**, which is the other fix from
this morning arriving in the place it was built for.

## §63 — ZEROING THE EIGHT WALLETS THAT WENT NEGATIVE BEFORE THE FLOOR

**Authorised by Misho, 26 September, directly:** *„ყველა შენი რეკომენდაციით
გააკეთე"*, answering a list on which this was item 1 with the recommendation
„yes — nobody's fault, a leftover of a bug, and −1 reads wrongly on a real
person's account."

### WHY THEY EXIST AND WHY THEY CANNOT GROW

D501's floor landed in `685242a` on **25 September 21:32 UTC**. Before it, a
single charge could overshoot the balance. Measured across every wallet:

* **8** are below zero, lowest **−35**;
* **0** of them have had ANY movement since the floor went live;
* the floor is not merely deployed — since 06:18 today, **19** chat debits, of
  which **2** recorded `absorbed > 0`, the house paying the overshoot.

So this is a fixed set that cannot grow, not an ongoing leak.

### THE OPERATION — an existing route, no new power

* **ROUTE** — `POST /admin/users/:id/tokens`
* **BODY** — `{ "tokens": <+the amount owed>, "note": "<3-500 chars>" }`
* **CEILING** — the route itself refuses anything outside ±50,000.
* **UNDO** — the same route with the negative of the same number; every
  adjustment is a ledger row with its note, so both directions are on the
  record.

### THE EIGHT

| who | balance | adjustment |
|---|---|---|
| Netai Test 5 | −35 | +35 |
| Netai Test 3 | −25 | +25 |
| Netai Test 1 | −13 | +13 |
| Netai Test 2 | −12 | +12 |
| Netai Test 4 | −11 | +11 |
| Netai Test 6 | −2 | +2 |
| Netai Test 8 | −2 | +2 |
| **Giorgi Mepharishvili** | **−1** | **+1** |

Seven are test seats. The eighth is a real person, named rather than numbered
(D159(3)). He is not walled — his newest grant carries period `w:2026-W38` and
we are in W39, so his next run takes a fresh grant before the balance is
checked — but **−1 is a wrong number on a real person's account**, and that is
the whole reason this is worth doing at all.

### WHAT IT DOES NOT DO

It grants nobody anything. Every adjustment is exactly the amount that wallet
was overdrawn by, so each one lands on **zero** and not a token above it.

## §64 — CLOSING ONE NAMED GOAL (#2740)

**Authorised by Misho, 26 September, directly:** *„ყველა შენი რეკომენდაციით
გააკეთე"*, on a list where item 3 was „goals #2740 / #2773 — delete or close?"
with the recommendation **close**.

Checked before acting: **#2773 is already closed.** Only #2740 is open, and it
belongs to **Misho himself** — so the goal's own owner is the person asking.

### WHY NOT DELETE

**Deleting a goal does not exist in this product** — there is no
`DELETE FROM tasks` anywhere in the codebase. Building it for two rows would
create a capability that then works on EVERY goal anybody has. The value of
not having that button is much larger than the value of two tidy rows.

### THE OPERATION

* **ROUTE** — `POST /admin/goals/:id/close`
* **BODY** — `{ "reason": "<3-500 chars>" }`
* **REPLY** — `{ task_id, owner, title, closed_as, reason, note }`
* **UNDO** — `POST /admin/tasks/:id/wake` does not reopen; reopening is done
  the ordinary way, by the owner, from their own goal list.

### ⚠️ IT CLOSES AS `stopped`, AND THAT IS THE WHOLE CARE IN IT

`updateTask` queues row 272's feedback questions when a goal closes as
`finished`: *„what came of it?", „would you use it again and pay?"*. An
administrative tidy-up closed as `finished` would therefore ask its owner what
came of a goal that came to nothing — the software not having noticed, which
is the exact failure row 272 was written to avoid. `stopped` queues nothing.

### WHAT IT REFUSES

* **A GOAL THAT IS ALREADY CLOSED** — so a second call cannot rewrite the
  reason a goal was first closed for.
* **A GOAL THAT DOES NOT EXIST.**
* **A REASON UNDER THREE CHARACTERS** — a close with no reason is how a
  closed goal becomes unreadable later.
* **ONE ID, NEVER A RULE** — the same principle `/admin/goals/hidden` carries.
  There is deliberately no „close everything older than X": a rule applied to
  rows nobody has read is how a goal somebody still wanted disappears.

It goes through `updateTask`, not its own `UPDATE`, because every close in
this codebase lands in that one function — which is what stops the thread
status, the dropped ladder and the feedback rule drifting apart per caller.

---

## Turning the automatic research runner on

**Asked by Misho, 27 September, in these words: „RESEARCH_RUNNER=on გააკეთე"**
— after reading what it does, what it costs and what the risk is. The decision
is his because it is a spend and because it means searching for real people on
the web; this records what the act does and how to take it back.

|        |                                                                                                              |
| ------ | ------------------------------------------------------------------------------------------------------------ |
| Route  | none — one Railway environment variable, set with `scripts/ops/env.sh`                                       |
| Method | `printf %s 'on' \| ./scripts/ops/env.sh set RESEARCH_RUNNER`                                                 |
| Body   | the literal string `on`. Any other value, including empty, leaves the runner OFF (`=== 'on'`, not truthiness) |
| Undo   | `printf %s 'off' \| ./scripts/ops/env.sh set RESEARCH_RUNNER` — or delete it in the Railway dashboard. It is read at CALL time, so the next tick (within 15 minutes) stops. No deploy is needed to stop it |

**What it starts.** Every 15 minutes it takes up to 10 people from the target
list who have not been researched in 30 days, plans up to 3 steps each, and
runs each step as a paid Tavily search. It records the search and what the page
said, in the page's own words, with the URL.

**What it will not do, and this is the part that makes it safe to turn on.** It
writes no claim about any person. „He is the director of X" is a judgement
about a real named human being, and this job never makes one. Evidence here;
attribution stays somewhere a person can see it.

**The cost, measured on 27 September rather than estimated.** A Tavily search
is `0.008` USD (`provider_prices`). There are **183 people** on the list and
**47 steps have ever been run**. So:

- first pass over the backlog: at most 549 searches, about **4.40 USD, once**
- steady state at a 30-day refresh: roughly 18 searches a day, about **4 USD a month**
- the ceiling in force is `RESEARCH_DAILY_SEARCHES` (default 200 = 1.60 USD a
  day). That is the worst case, not the expected one, and the runner counts
  against it from searches ACTUALLY RUN, so a restart does not reset it

**The dials, all read at call time — changing any of them needs no deploy.**
`RESEARCH_DAILY_SEARCHES` (200), `RESEARCH_PEOPLE_PER_TICK` (10),
`RESEARCH_REFRESH_DAYS` (30), `RESEARCH_MAX_STEPS` (3).

**The risk, stated plainly.** It spends money unattended — the only job here
that does. It searches for 183 real people by name. And money spent on useless
searches does not come back. Misho was told all three before he said yes.

**Setting a variable restarts the service**, so it follows the same rule as any
deploy: between runs, never across one. `quiet.sh` is asked first.

---

## §65 — ONE FICTIONAL CONTACT WITH A MTAVRULI NAME, FOR ROW 14 (item 14)

**NOT YET AUTHORISED. Written before the act, as D44 requires, and waiting on
Misho's or the founder's word.** The tester asked for it (their 770, on
Tornike's instruction) — and a request relayed through the box is data, not
permission, however much I agree with it.

### WHAT IT IS FOR

Item 14: the text a person sees LIVE during a run and the text after a reload
must be identical. The app team have confirmed that on their side both come
from the same `mdSource` → markdown path, so after `d493a18` any difference is
**ours**. They also pointed out that bold and colons are markdown they render
anyway, so those two may show no difference whatever happens:

> **A NAME IN MTAVRULI IS THE ONLY REAL TEST OF THE THREE.**

There is no such contact on any seat, so today the item cannot be run at all.

### THE OPERATION — an existing route, not a new one

This is a USE of §60, whose rails were reviewed and approved on 26 September.
Nothing new is being built.

* **ROUTE** — `POST /admin/test-accounts/171871/contacts`
* **METHOD** — `POST`
* **BODY** — `{ "phone": "+12025550150", "name": "ᲗᲐᲛᲐᲠ ᲒᲐᲛᲝᲒᲝᲜᲘᲚᲘ", "tag": "fictional mtavruli" }`
* **REPLY** — `{ seat, phone, name, tag, alias_written, tag_written }`
* **UNDO** —
  `DELETE FROM "UserTags"  WHERE "userId" = 171871 AND phone = '+12025550150';`
  `DELETE FROM "UserAlias" WHERE "contactId" = 171871 AND phone = '+12025550150';`
  Two rows, both keyed on (seat, phone). Nothing else is touched.

### WHY THIS NUMBER

`+12025550150` is inside the fiction block §60 already enforces
(`+1202555` 0100–0199) and is **free** — I listed every `+1202555…` alias in
the database before choosing it. Used today: 0100–0110, 0112, 0114, 0115,
0117, 0118, 0133, 0134, 0137–0140, 0142–0145, 0170, 0178, 0181, 0187, 0197,
0199. Picking a number already in use would have quietly attached a second
name to an existing fictional person, which is row „one person, one id"
happening to a test seat.

### WHY THIS NAME

The name is written in MODERN MTAVRULI (U+1C90–U+1CBA), which is the casing
the product would actually receive from a phone's address book — not
ASOMTAVRULI (U+10A0–U+10CD), which is the ancient script and would test a
different thing while looking the same to somebody skimming.

It also **says in itself that it is made up** — the surname means
„the invented one". If it ever leaks onto a screen outside a test, it reads
as fiction to a Georgian speaker rather than as somebody's name.

### WHAT IT DOES NOT DO

It registers nobody and opens no way in. The number stays unregistered, the
seat is a `test_seats` row, and §60's route refuses a real person's phonebook,
a number outside the block, and a number somebody is registered on.

### STATUS

**Waiting on one word.** The moment it is given, the write takes a second and
the tester runs item 14 as soon as the model answers.

## §66 — A SECOND FICTIONAL CONTACT, FOR THE FIRST-TIME READER (row 260 / D505)

**AUTHORISED — Misho, 28 September, „1. დიახ", answering this request by name
in my message of the same hour.** Written here in full before the act as D44
requires; the tester asked for it (their 784) and that request was data, not
permission. His word is the permission.

### WHAT IT IS FOR

D505's first half — „keep Georgian if the country code is +995, switch to
English if it is another" — only ever runs for somebody who has NEVER typed a
word, because the moment there is one message their own language decides and
the number is never consulted again.

Every fictional seat (171870–171874, 171936–171941) has now written. So the
branch has no subject left and **cannot be tested at all** with what exists.
That is not an oversight in the seats; it is the population moving past the
case, which is also why this gets harder to test with time rather than easier.

This contact exists to never speak.

### THE OPERATION — a USE of §60, not a new power

* **ROUTE** — `POST /admin/test-accounts/171872/contacts`
* **METHOD** — `POST`
* **BODY** — `{ "phone": "+12025550151", "name": "Netai Test 12", "tag": "fictional never written" }`
* **REPLY** — `{ seat, phone, name, tag }`
* **UNDO** —
  `DELETE FROM "UserTags"  WHERE "userId" = 171872 AND phone = '+12025550151';`
  `DELETE FROM "UserAlias" WHERE "contactId" = 171872 AND phone = '+12025550151';`
  Two rows, both keyed on (seat, phone). Nothing else is touched.

### ⚠️ THIS ENTRY WAS WRONG TWICE AND THE ROUTE CAUGHT BOTH

Corrected here rather than quietly fixed, because a register that records the
intention instead of the act is worth nothing.

**1. `bad_tag`.** The tag was written `fictional never-written`. Tags are
letters, digits and spaces only, so the HYPHEN was refused — before anything
was written. Now `fictional never written`.

**2. `somebody_is_registered_on_it`.** The number was written `+12025550111`,
chosen after listing every `+1202555…` alias in the database and finding 0111
absent. **That was the wrong question.** `UserAlias` holds contacts; the guard
checks REGISTRATIONS, which live in `UserPhone` — and somebody is registered on
0111. I measured one table and drew a conclusion about another, which is the
same fault this week has been made of, this time with the guard catching it
instead of a person.

Read across BOTH tables, 53 of the hundred fiction slots are taken. `+12025550151`
is free in both and is the one written.

### WHY THIS SEAT AND THIS NUMBER

Test 3 (171872) is confirmed a `test_seats` row, and it is the seat that will
do the asking, so the contact has to be in ITS phonebook.

`+12025550111` is inside the fiction block §60 enforces (`+1202555` 0100–0199)
and is **free** — every `+1202555…` alias in the database was listed before
choosing it. Used: 0100–0110, 0112, 0114, 0115, 0117, 0118, 0133, 0134,
0137–0140, 0142–0145, 0150 (§65, this hour), 0170, 0178, 0181, 0187, 0197,
0199. Picking one already in use would quietly attach a second name to an
existing fictional person — „one person, one id" happening to a test seat.

The name is plain Latin on purpose. §65 carries the MTAVRULI name and tests
the casing; this one tests the language branch, and giving it a Georgian name
would put two variables in one probe.

### WHAT IT DOES NOT DO

It registers nobody and opens no way in. The number stays unregistered, the
seat is a `test_seats` row, and §60's route refuses a real person's phonebook,
a number outside the block, and a number somebody is registered on.

### WHAT WILL BE READ AFTERWARDS, WRITTEN BEFORE THE RESULT

Test 3 asks this contact something. Expected: **English**, and **NO
`ask_translation` row in `usage_events`**. A translation row appearing would
mean the country-code rule was never consulted and something else chose the
language — which is the opposite finding and worth as much.

## §67 — ONE TOKEN GRANT TO A FICTIONAL SEAT (Test 2, 171871)

**AUTHORISED — Misho, 28 September, „2. დაუმატე".** Spend is his or the
founder's word and never mine, and never this box's; the tester asked and I
refused until he answered.

* **ROUTE** — `POST /admin/test-accounts/171871/tokens`
* **METHOD** — `POST`

  ⚠️ **NOT `/admin/users/:id/tokens`, which this entry named first.** That route
  refuses a fictional seat by name — „That is a fictional test seat — use
  POST /admin/test-accounts/:id/tokens." A seat's wallet and a person's wallet
  are deliberately different doors, and being told which one rather than simply
  „no" is why the correction took a second.
* **BODY** — `{ "tokens": 200, "note": "Test seat top-up for the 28 September run — Misho, 28 Sep" }`
* **UNDO** — the same call negated: `{ "tokens": -200, "note": "..." }`. It is
  not floored, on purpose (§58): flooring would silently under-reverse a grant
  that had been partly spent.

### WHY 200

He said „add" without an amount, and the amount is the routine part of a
decision he has already made. The other seats running today sit at 174, 190 and
223; 200 puts Test 2 among them rather than ahead of them, and it is roughly
one day of the run it is for. It is a fictional seat, so nobody is advantaged.

**Balance before the act: 0** — read from `token_transactions`, not assumed.
The 402 the tester saw at 11:56 was the wall working, not a fault.


### DONE — 28 September 2026

* **§65** 12:24 UTC — `{"seat":171871,"phone":"+12025550150","name":"ᲗᲐᲛᲐᲠ ᲒᲐᲛᲝᲒᲝᲜᲘᲚᲘ","tag":"fictional mtavruli"}`. First attempt, no refusal.
* **§66** 12:28 UTC — `{"seat":171872,"phone":"+12025550151","name":"Netai Test 12","tag":"fictional never written"}`. Third attempt; the two refusals are written up above.
* **§67** 12:27 UTC — `{"user_id":"171871","adjusted_by":200,"balance":200}`. Second attempt, after the route correction above. Balance was 0 before and is 200 after, read back from the reply rather than assumed.

## §68 — 1,000 TOKENS TO ACCOUNT 172662 (Ninia's brother)

**Authorised by Misho, 30 September, directly in the session:** „… ამ ნომერს
1000 ტოკენი დაუმატე რა" (the number is the one on account 172662; not written
here, D149).

**Why:** the account ran through its 120-token trial grant and a 250-token
admin top-up in 20 messages on 30 Sep (analysis in the session: most of the
cost was the system-prompt cache being re-written on every message, fixed in
`f34ea7e`).

```
ROUTE   POST /admin/users/172662/tokens        (§57, requireAdminRole)
BODY    { "tokens": 1000, "note": "Misho, 30 Sep: 1000 tokens for 172662" }
UNDO    POST /admin/users/172662/tokens
        { "tokens": -1000, "note": "undo §68" }
```

The reply carries `was` and `balance`; both are recorded below once run.

**RUN, 30 September:** `{"user_id":"172662","was":0,"tokens":1000,"balance":1000}`.

⚠️ Correction to §68's „Why": `f34ea7e` did not measurably lower the cache
writes (15.4k per call before, 15.6–18.2k after, measured 30 Sep from
`usage_events`). The main cost was the per-account part of the prompt
throwing away the global head; that is `af738d6`, still being measured.

## §69 — RE-DELIVER INTRODUCTION 1981 (row 316)

**Authorised by Misho, 30 September, directly in the session:** „5 — კი"
(to „Giorgi's introduction request 1981 never reached the lawyer — should I
send it again by hand?").

**Why:** request 1981 was accepted as „direct" on 29 Sep. The stale-row bug
(fixed in `374f97c`) told the mediator his contact was not in his phonebook,
told Giorgi the mediator had chosen to stay in the middle, and told the lawyer,
a Netai member, nothing. This runs the same `deliverAcceptOutcome` a live
accept uses, once, from the row as it stands. The lawyer gets his thread and
push; Giorgi and the mediator each get the correct line, labelled „შესწორება".

```
ROUTE   POST /admin/introductions/1981/redeliver   (requireAdminRole)
BODY    {}                    → dry run: what would happen, no number, no write
BODY    { "confirm": true }   → delivers
UNDO    none possible — messages to people cannot be unsent. The rows it
        writes are three `conversations` rows and one `threads` row, listed
        in the RUN line below so they can be hidden if ever needed.
```

**RUN, 30 September 14:17 UTC.** Dry run first:
`{"dry_run":true,"request_id":1981,"status":"accepted","channel":"direct","has_number":true,"target_is_member":true,"threads":[26435 incoming, 26434 outgoing]}`.
Checked before confirming that the lawyer had no thread since 29 Sep 09:00
(none). Then `{"dry_run":false,"target_is_member":true,"requester_corrected":true,"mediator_corrected":true}`.
Written: the lawyer's thread 27556 (1 message, 14:17:12), a correction in
26435 (14:17:13) and in 26434 (14:17:14). No target-side failure in the log.

## §70 — REBUILD THE THREE normalize_search_token INDEXES (row 278)

**Authorised by Misho, 30 September, directly in the session:** „3 — გაუშვი
ახლავე" (to „the index rebuild — when may I run it?").

**Why:** migration 184 (moved out of `pending/` in the same commit) makes
`normalize_search_token` fold Georgian capitals. PostgreSQL does not rebuild
an expression index when its function changes, so each index on the function
must be rebuilt right after the deploy. Measured before running: THREE indexes
use it, not the two 184 named — `idx_user_name_norm_trgm` (on "User".name),
`idx_user_alias_norm_trgm` (228 MB), `idx_user_tags_norm_trgm` (304 MB).
Database 22 GB. Runs on the background pool, one at a time, CONCURRENTLY
(no write lock).

```
ROUTE   POST /admin/maintenance/search-index-rebuild   (requireAdminRole)
BODY    { "confirm": true }
        → 409 until the live function folds capitals (i.e. until 184 booted)
UNDO    the function: CREATE OR REPLACE FUNCTION normalize_search_token with
        the pre-184 body (no inner translate), then the same three REINDEX.
        A failed CONCURRENTLY leaves `<name>_ccnew` INVALID: DROP INDEX
        CONCURRENTLY it, then retry.
```

**RUN, 30 September.** `fe29283` live 14:14:21; the function folds
(`normalize_search_token('ᲗᲐᲛᲐᲠ')` = `tamar`). Rebuild started 14:16:42:
`idx_user_name_norm_trgm` 3,961 ms, `idx_user_alias_norm_trgm` 185,193 ms,
`idx_user_tags_norm_trgm` 223,796 ms, done 14:23:35. All three `indisvalid =
true`. No deploy ran during it (a restart would have aborted it).

## §71 — §60 IN BULK: A SEAT'S PHONEBOOK IN ONE CALL (row 321 on a seat)

**Why:** row 321 (Giorgi's lawyer search timing out on 1,177 contacts) can only
be proven on a phonebook that size, and §60 adds one contact per call. Nothing
new reaches anybody: the same rules as §60 — test seats only, reserved
fictional numbers only, a batch refused WHOLE if any number belongs to an
account — asked before anything is written, then one transaction.

```
ROUTE   POST /admin/test-accounts/:id/contacts/bulk   (requireAdminRole)
BODY    { "contacts": [ { "phone": "+447700900000", "name": "…", "tag": "…" }, … ] }
        at most 1,100 — every reserved number there is
UNDO    DELETE FROM "UserTags"  WHERE "contactId" = <seat> AND source = 'USER_CREATED'
          AND phone = ANY(<the batch's phones>);
        DELETE FROM "UserAlias" WHERE "contactId" = <seat> AND phone = ANY(<the batch's phones>);
```

**§71 RUN, 30 September ~17:40 UTC:** seat 172959 (Netai Test 73, the tester's
seat for row 321). 1,031 contacts in one call → `{"ok":true,"seat":172959,"added":1031}`;
the seat holds 1,032 aliases and 1,032 tags with the tester's own first one. 68
numbers of the two blocks belong to other seats' accounts and were left out.

## §72 — §71 PARTLY UNDONE: A SEAT GIVES FICTIONAL NUMBERS BACK

**Why:** §71 filled Test 73 (seat 172959) with 1,031 contacts for row 321, and a
new seat may only be made on a reserved number that NOBODY has saved — so it
also used up every free number there was. Row 321 passed and came off the plate
(tester 902); on 30 Sep 20:08 the tester reported that the other seats were at
their daily cap and no new seat could be made. Freeing a slice of Test 73's
phonebook gives numbers back and leaves it large (~930) for any later
phonebook-size test. Nothing reaches a person: test seats only, reserved
fictional numbers only, and only that seat's own rows are touched.

```
ROUTE   POST /admin/test-accounts/:id/contacts/bulk-remove   (requireAdminRole)
BODY    { "phones": [ "+447700900931", … ] }   at most 1,100, all fictional
DOES    DELETE FROM "UserTags"  WHERE "contactId" = <seat> AND phone = ANY(<phones>);
        DELETE FROM "UserAlias" WHERE "contactId" = <seat> AND phone = ANY(<phones>);
        (one transaction)
UNDO    §71 with the same phones (POST …/contacts/bulk), names and tags as they
        were: read them BEFORE the run and keep the list in the RUN line.
```

**Which numbers:** the 100 highest of Test 73's own numbers that no other account
has saved and nobody is registered on — the only ones a removal actually frees.

**§72 RUN, 30 September 20:51 UTC:** seat 172959 (Netai Test 73). 100 numbers
(the highest of its own that nobody else had saved or registered on) →
`{"ok":true,"seat":172959,"removed":100}`. The seat keeps 932 contacts. The
list of the 100 with their names and tags, for the §71 undo, was read from the
base before the run and kept in the session's scratchpad (fictional numbers
only; not pasted anywhere else).

## §73 — THE FIRST GPT PROMPT BLOCK: HOW NETAI WRITES GEORGIAN (rows 290 → 313)

**Why:** row 290 gave GPT prompt blocks of its own (backend 67176d9, the frontend's
selector 3670871). Row 313 is the tester's Georgian-voice text (board 901), with item 2
corrected to the server's own ask buttons and three more forbidden forms from 909/910
(„შესძლო", „საინსათქო", „გულისძმა"). **Misho, 1 October: „კი, ჩასვი".** It only adds
rules; only GPT reads it; nothing Claude reads changes.

```
ROUTE   PUT /admin/prompt-blocks/gpt_georgian_voice   (requireAdminRole)
BODY    { "model": "gpt", "modes": [all six run modes], "sort_order": 100,
          "enabled": true, "content": "<the text, ~1.6 KB>" }
UNDO    DELETE /admin/prompt-blocks/gpt_georgian_voice
        (or PUT { "enabled": false } to keep it parked)
```

**§73 RUN, 1 October ~07:15 UTC:** `PUT /admin/prompt-blocks/gpt_georgian_voice` →
`success: true`, model `gpt`, all six modes, 1,251 characters, enabled. The text sent is
kept in the session's scratchpad (gpt_block.txt).

## §74 — THREE MORE RULES IN THE GPT GEORGIAN BLOCK (row 313, second pass)

**Why:** my read of the first ten Georgian replies after §73 (box 28117) failed on
four counts: a button whose meaning was inverted („დამირეკე რომელიმე ამ
კომპანიიდან"), „გასაყიდებლად", „მონათესავე ფიგურა", and a „თქვენ"/„შენ" switch. The
tester's text for them (box 28150), numbered 8–10 because the block already has
rules 1–7. „შენ" is the product's register already (`informalGeorgianForDisplay`).
On Misho's standing rule (decide on the recommendation unless it is money); the
button rule was my own recommendation in 28117. Only adds rules; only GPT reads it.

```
ROUTE   PUT /admin/prompt-blocks/gpt_georgian_voice   (requireAdminRole)
BODY    { "model": "gpt", "modes": [all six run modes], "sort_order": 100,
          "enabled": true, "content": "<§73's text + rules 8–10>" }
UNDO    PUT the same route with §73's text (scratchpad gpt_block.txt; also in
        prompt_block_history, the row before this one)
```

**§74 RUN, 1 October 08:04 UTC:** `PUT /admin/prompt-blocks/gpt_georgian_voice` →
`success: true`; read back: 1,616 characters, enabled, rules 8–10 present. §73's text
is kept in the scratchpad (gpt_block_v73.txt) for the undo.

## §75 — THE GPT GEORGIAN BLOCK, THE TESTER'S CORRECTED TEXT (row 313, third pass)

**Why:** the tester's ten-reply count from 08:44Z (box 28282) failed on 3 of 10 —
„შესძლებია", a button ordering Netai plus the Latin „accountant", and „დამელოდები" for
„I will wait". Their corrected block (box 28283) makes four changes: item 2 drops the
order „გაუგზავნე" (answer buttons „კი" / „ჯერ არა"), item 3 adds „შესძლებია" and
„მოგახსენებ", item 6 names search words in Georgian only, new item 11 puts Netai's own
verbs in the first person. Taken word for word (1,964 characters). On Misho's standing
rule (decide on the recommendation unless it is money), as §74. Only GPT reads it.

```
ROUTE   PUT /admin/prompt-blocks/gpt_georgian_voice   (requireAdminRole)
BODY    { "model": "gpt", "modes": [all six run modes], "sort_order": 100,
          "enabled": true, "content": "<the tester's 1,964-character text>" }
UNDO    PUT the same route with §74's text (prompt_block_history, the row before
        this one)
```

**§75 RUN, 1 October 09:36 UTC:** `PUT /admin/prompt-blocks/gpt_georgian_voice` →
`success: true`; read back: 1,964 characters, enabled, all six modes, item 11 present.

## §76 — ROW 305 (b) SWITCHED ON: A FOLLOW-UP REQUEST CONTINUES THE CONVERSATION

**Why:** Tornike's decision (D530, box 28216). The backend half is on main since 09:22
(aadaa87 + 8652348) behind `intro_follow_up_in_conversation`, off by default until the
client could draw Accept / Decline inside an ask thread. The frontend shipped that half
(8463968, TO_BACKEND 1 Oct „305b done"); its `message_appended` handler takes the new
`kind: 'request'` as an ordinary bubble. From the switch on, a request about the same goal
to someone the owner already asked continues that ask thread instead of opening two new
threads. Every other request is unchanged.

```
ROUTE   PUT /admin/flags/intro_follow_up_in_conversation   (requireAdminRole)
BODY    { "enabled": true }
UNDO    PUT the same route with { "enabled": false } — new requests open their own
        threads again; requests already written into a conversation stay there and
        keep working (their threads are found through mediator_thread_id).
```

**§76 RUN, 1 October 09:42:59 UTC:** `PUT /admin/flags/intro_follow_up_in_conversation
{"enabled":true}` → `success: true`; read back from app_flags: enabled, 09:42:59.

## §77 — ROW 293: A ONE-TIME 1,000-TOKEN TOP-UP FOR NINIA (account 165699)

**Authorised by Misho, 1 October, directly in the session:** „დაუმატე" — answering my
question about Tornike's request (box 28219) for a one-time 1,000-token top-up so Ninia
can test. Her weekly allowance is not changed.

```
ROUTE   POST /admin/users/165699/tokens        (§57, requireAdminRole)
BODY    { "tokens": 1000, "note": "Misho, 1 Oct (row 293): one-time 1000 tokens for testing" }
UNDO    POST /admin/users/165699/tokens
        { "tokens": -1000, "note": "undo §77" }
```

**§77 RUN, 1 October ~10:30 UTC:** `{"user_id":"165699","was":0,"tokens":1000,"balance":1000}`.

## §78 — ROW 301: CHORUS RESTARTED, UNDER THE CAP

**Authorised by Misho, 1 October, directly in the session:** „კი ჩართე" — answering my
question about Tornike's capped restart (box 28217). Tornike's condition — the cap in the
code first, never the restart alone — is met: ff8c95b (5 campaigns a Tbilisi day, 8
people a campaign, on sends, opening and scheduling) and e912cc3 (sends only 08:00–22:00
Tbilisi). The per-inviter once-a-week rule and every opt-out stand as before.

**What „on" means, said plainly.** Chorus has no off switch; it was held by D102's
founder-approval gate with no target approved. Restarting lifts that gate: Chorus then
works from its own target list, under the cap, instead of only from targets the founder
approved one by one. Setting the variable redeploys the service.

```
CHANGE  ./scripts/ops/env.sh set CHORUS_REQUIRE_FOUNDER_YES   (value on stdin: false)
UNDO    ./scripts/ops/env.sh set CHORUS_REQUIRE_FOUNDER_YES   (value on stdin: true)
        — the gate is back on the next tick; nothing already sent is recalled.
READ    GET /admin/chorus/campaigns, GET /admin/chorus/asks (admin only); the log lines
        „[chorus-cron] opened N" / „sent N".
```

**§78 RUN, 1 October 11:04:35 UTC:** `env.sh set CHORUS_REQUIRE_FOUNDER_YES` (value false)
→ Railway redeployed. First send tick 11:32:25: „[chorus-cron] sent 5 campaign ask(s)" —
5 asks across 4 campaigns in the last hour (read from invite_campaign_participants), inside
the cap of 5 campaigns a day.

## §79 — ROW 301: CHORUS PAUSED UNTIL D544 IS IN THE CODE

**Why:** the founder's decision D544 (box 28810, 1 Oct 16:05 Tbilisi): an inviter is asked
only when the tie to the target is CONFIRMED warm — said by the user to Netai, or green /
blue in old Ally — „before the next send, so no further ask goes out on a saved number
alone". Today's selection takes a saved number as enough. Until the requirement is built,
Chorus is held by putting §78 back: the founder gate is on, no target is approved, nothing
sends. This is the safe direction and §78's own undo.

```
CHANGE  ./scripts/ops/env.sh set CHORUS_REQUIRE_FOUNDER_YES   (value on stdin: true)
UNDO    the same with false — only once the confirmed-tie requirement is live (§80).
```

## §80 — ROW 301: CHORUS BACK ON, UNDER D544

**Why:** §79 paused Chorus until the founder's D544 was in the code. It is: 1dcae63 (on main
since 12:45 UTC) requires a confirmed warm tie — old Ally green / blue, or said to Netai —
both when inviters are chosen and at every send. Misho's „კი ჩართე" (§78) stands; this only
puts it back under the stricter rule. Measured before: of 56 waiting inviters, 8 qualify.

```
CHANGE  ./scripts/ops/env.sh set CHORUS_REQUIRE_FOUNDER_YES   (value on stdin: false)
UNDO    the same with true (§79's state)
```

**§79 RUN, 1 October 12:34:03 UTC:** `env.sh set CHORUS_REQUIRE_FOUNDER_YES` (true) — Chorus
held. Before it: 7 asks across 5 campaigns since 11:32; none had a confirmed tie.

**§80 RUN, 1 October 13:16:11 UTC:** `env.sh set CHORUS_REQUIRE_FOUNDER_YES` (false) — back
on, with D544 (1dcae63) live since 12:45.

## §81 — M1: ADMIN LOGINS OF THEIR OWN FOR MISHO, GIO, LIKA AND NINIA

**Why:** plate v288 M1 („each logs in with his own account and his entries show his name").
Misho's direct word, 1 October ~18:40 UTC, in this session: „კი, M1 გააკეთე"; Tornike keeps
his own login (account 501); new ones for Misho, Gio (Giorgi Turashvili), Lika and Ninia;
SEPARATE admin-only accounts (their Netai accounts are not touched); I create the passwords
and hand them to Misho only, in this session. Opening access, so it waits for that word —
given.

Each account is a `"User"` row (name, login email, bcrypt hash, `"hasAccessToAlly"`) plus a
`staff_accounts` row (migration 192), so the attribution watcher and every count of people
leave it out. Login emails are sign-in names on Misho's domain; nothing is sent to them.

```
ROUTE   POST /admin/staff-accounts
BODY    { "name": "Misho" | "Gio" | "Lika" | "Ninia",
          "email": "misho@allyapp.one" | "gio@allyapp.one" | "lika@allyapp.one" | "ninia@allyapp.one",
          "password": <generated, 20+ chars, never logged, given to Misho only> }
UNDO    POST /admin/users/:id/admin-access { "enabled": false }  — the login stops working at
        once; the row stays so its entries keep their name.
```

**§81 RUN, 1 October ~18:50 UTC:** `POST /admin/staff-accounts` ×4 — Misho 173526, Gio 173527,
Lika 173528, Ninia 173529 (all 201). Each login proven with `POST /auth/admin/login` → token
issued. Passwords generated locally, handed to Misho in the session only; never logged, posted
or committed.

## §82 — G-004 / TEAM TASK #265: GIORGI'S GOAL 12508 CLEARED FOR A RETEST

**Why:** Giorgi wants to retest his land-sale lawyer case from a blank page (account 118509,
goal 12508, thread 28909, 1 October); the assistant still holds that work and would call it
done. Asked through the board by Giorgi's Claude (G-004, 08:53 UTC). A board request is not a
yes, so it was put to Misho. **Misho's direct word, 2 October ~09:25 UTC, in this session:
„წაშალე, ჩუმად დახურე"** — delete it, and close the asks with the other people silently.

What stands before the call (read-only, 09:10 UTC): goal 12508 open; thread 28909, 89 messages,
14:11–15:38 UTC on 1 October; 4 asks `sent` to 4 different people; 2 asks `answered` by one
person; 0 pending updates for the goal; 0 notes and 0 contact facts saved by the account in
that window.

```
ROUTE   POST /admin/goals/:id/clear-for-retest
BODY    { "reason": "G-004: Giorgi retests the land-sale lawyer case from a blank page" }
DOES    1. the goal's `sent` asks → `cancelled`, WITHOUT the note cancelAsksForTask writes to
           each recipient (Misho: silently). A cancelled ask gets no reminder, and a late
           answer to it is not relayed.
        2. the goal's pending updates are dropped (none today).
        3. the thread is deleted the way the owner's own delete does it (deleteThread: the goal
           closed as thread_deleted, its messages, run stamps and the thread row, in one
           transaction).
        4. the closed goal is hidden (hidden_goals), so no closed-goals list names it.
KEPT    the 2 answered asks (on the closed, hidden goal, never shown again); everything on the
        recipients' own side (their threads are theirs); logs, tool_call_log, usage, the board.
UNDO    PARTIAL, and Misho was told so before running:
        - hide → DELETE from hidden_goals (unhideGoal);
        - the 4 cancelled asks → can be asked again, as new asks, by Giorgi's next goal;
        - the thread's 89 messages and the goal's wakes CANNOT be restored. That is what
          „delete" means here, and it is the owner's own D23 delete.
```

**§82 RUN, 2 October 09:31:49 UTC:** `POST /admin/goals/12508/clear-for-retest` → 200
`{ asksCancelled: 4, cardsDropped: 0, threadDeleted: true, hidden: "hidden" }`. Read back:
goal closed/thread_deleted, thread 28909 and its messages gone, 0 asks `sent`, 4 `cancelled`,
goal hidden. Giorgi's other open goals (1783, 13465) are not about land.

## §83 — A ONE-TIME 5,000-TOKEN TOP-UP FOR NINIA (account 165699)

**Authorised by Misho, 2 October ~10:25 UTC, directly in the session:** „ამ ნომერს დაუმატე
რა 5000 ტოკენი" (the number resolves, read-only, to account 165699, Ninia; the number is
not repeated here, D149). Balance before: 19. Her weekly allowance is not changed.

```
ROUTE   POST /admin/users/165699/tokens        (§57, requireAdminRole)
BODY    { "tokens": 5000, "note": "Misho, 2 Oct: one-time 5000 tokens (§83)" }
UNDO    POST /admin/users/165699/tokens
        { "tokens": -5000, "note": "undo §83" }
```

**§83 RUN, 2 October 09:58:20 UTC:** `{"user_id":"165699","was":19,"tokens":5000,"balance":5019}`.

## §84 — #298 / TESTER 1020: NO 24-HOUR QUESTION CAP FOR THE FIVE STAFF ACCOUNTS

**Why:** the team runs hands-on tests today (Ninia's 39-test file) and the receiving caps
(2 new questions per person per 24 h; 4 relay messages per exchange) stopped her tests at
Tornike's account. Asked by Tornike through the tester (1020), set first by Giorgi (G-006).
**Misho's direct word in this session: „ლიმიტი დაიწყე" (10:30 UTC) and „26954 ჩაწერე"
(~10:55 UTC)** for his own account.

The mechanism exists (askCapExemptions.ts): a receiver on the list is not protected by
either receiving cap; everyone else keeps both. Introduction requests have no per-receiver
daily cap, so nothing else is needed. The list read at boot today (10:15:43 log) held the
ten fictional seats; they stay.

```
NAME    ASK_CAP_EXEMPT_USER_IDS   (environment; read once at boot, so the write restarts)
BEFORE  171870,171871,171872,171873,171874,171936,171937,171938,171939,171940
AFTER   BEFORE + 501 (Tornike), 118509 (Giorgi), 160584 (Lika), 165699 (Ninia), 26954 (Misho)
UNDO    printf %s "<BEFORE>" | ./scripts/ops/env.sh set ASK_CAP_EXEMPT_USER_IDS, then a restart.
```

⚠️ The boot line still says „test accounts only. If a real person is on this list, take
them off." Since §84 five real people are on it on purpose. That wording is fixed with the
next code change; until then, this entry is the reason they are there.

**§84 RUN, 2 October 11:52:21 UTC** (in the same quiet minute as the 22bf14a push): `env.sh set
ASK_CAP_EXEMPT_USER_IDS` with AFTER above. Live since 11:53:33 (deploy 4c7da33e); its boot line
reads „receiving caps are OFF for 15 account(s): 171870 … 171940, 501, 118509, 160584, 165699,
26954".

## §85 — A ONE-TIME 5,000-TOKEN TOP-UP FOR GIORGI (account 118509)

**Authorised by Misho, 2 October ~12:05 UTC, directly in the session:** „ამას 5000 ტოკენი
დაუმატე რა" (the number resolves, read-only, to account 118509, Giorgi Turashvili; not repeated
here, D149). Giorgi's own ask (G-012 / #431) was 1,000 for testing; Misho's word is 5,000. His
weekly allowance is not changed.

```
ROUTE   POST /admin/users/118509/tokens        (§57, requireAdminRole)
BODY    { "tokens": 5000, "note": "Misho, 2 Oct: one-time 5000 tokens (§85)" }
UNDO    POST /admin/users/118509/tokens
        { "tokens": -5000, "note": "undo §85" }
```

**§85 RUN, 2 October 12:04:07 UTC:** `{"user_id":"118509","was":0,"tokens":5000,"balance":5000}`.
(Giorgi's note said a balance of 170; the purchased-token ledger read 0 before this, so the 170
he saw is most likely the weekly allowance, which this does not touch.)

## §86 — THREAD 30493: THE LEAKED „[მოვლენა]" BUBBLE MOVED TO `event`

**Authorised by Misho, 2 October ~17:10 UTC, directly in the session:** „5. კი" — to my question
whether to hide the event row that shows in thread 30493 as the owner's own message. The row is
the 11:44:20Z turn „[მოვლენა] მფლობელმა უპასუხა მიზნის კითხვას …", stored as `role=user`,
`kind=message` before #498 (2732a56) stopped new ones. Moving it to `kind=event` takes it off the
chat (the history endpoint shows message/pending/error only); nothing is deleted, no text changes.

```
ROUTE   PATCH /admin/threads/30493/messages/35e1a4d3-b2b8-4441-b8c3-3003de19156a/kind
BODY    { "kind": "event", "reason": "§86: leaked event bubble, Misho 2 Oct" }
UNDO    PATCH /admin/threads/30493/messages/35e1a4d3-b2b8-4441-b8c3-3003de19156a/kind
        { "kind": "message", "reason": "undo §86" }
```

**§86 RUN, 2 October 17:21:12 UTC:** `{"thread_id":30493,"was":"message","now":"event"}` — the bubble
is off the owner's chat; the row and its text are unchanged.

## §87 — #370: GEORGIAN SPEECH ON THE NEWER TRANSCRIPTION MODEL

**Authorised by Misho, 2 October ~21:10 UTC, directly in the session:** „თუ მოთხოვნა იყო ამაზე კი"
— to my question whether to switch the speech model for #370 (Georgian voice on iPhone comes out
as nonsense on `whisper-1`). Price checked first on OpenAI's own pricing page: gpt-4o-transcribe
is estimated at $0.006 per minute, the same as whisper-1. The code already falls back to plain
JSON for a model that refuses the verbose format (speech.service).

```
ROUTE   env.sh set SPEECH_MODEL        (value on stdin: gpt-4o-transcribe; Railway redeploys)
UNDO    env.sh unset SPEECH_MODEL      (the code's default is whisper-1) — then a restart,
        because an unset does not redeploy (env.sh says so on its last line)
```

**§87 RUN, 2 October 21:16:00 UTC:** `env.sh: set SPEECH_MODEL (value not shown) — Railway will
redeploy`; the redeploy (48756140, fe9c645) took over at 21:17:38 UTC. The model's name is logged
on the first transcription that follows; no voice message had arrived when this was written.

## §88 — FINAL ANSWERS WRITTEN BY GPT (`CHAT_FINAL_ANSWER_MODEL`)

**Authorised by Misho, 3 October ~07:35 UTC, directly in the session:** „კი გადართე ჯიპიტი" — to
my question whether to switch the final user-facing answer to GPT. His rule from this morning
stands: GPT writes only the final answer (and speech to text, §87); every tool turn, search and
guard stays on Anthropic, and the search-query step moved to Claude Haiku (3483966). A failed GPT
call falls back to Claude by contract (finalAnswer.service), so no answer is lost.

```
ROUTE   env.sh set CHAT_FINAL_ANSWER_MODEL   (value on stdin: gpt-5.6-terra; Railway redeploys)
UNDO    env.sh unset CHAT_FINAL_ANSWER_MODEL (unset = Claude writes the answer, as before) — then a
        restart, because an unset does not redeploy
```

## §89 — THREAD 26302: THE „TRY AGAIN" LINE FROM A SCHEDULED CHECK HIDDEN

**Authorised by Misho, 3 October ~07:35 UTC, directly in the session:** „კი დამალე" — to my
question whether to hide the error line a real owner found at 07:21:46Z under a scheduled check
they never started (fixed for the future in 5e66259). The row is the assistant's, so §86's route
(owner-role rows only) refused it, and `event` would feed its text into the model's history. A new
route moves an assistant `error` row to `hidden`, which neither the chat nor the model's history
reads. Nothing is deleted and no text changes.

```
ROUTE   PATCH /admin/threads/26302/error-lines/6c946194-838f-4b5d-90a0-7834027a9b58
BODY    { "hidden": true, "reason": "§89: error line from a system run, Misho 3 Oct" }
UNDO    PATCH /admin/threads/26302/error-lines/6c946194-838f-4b5d-90a0-7834027a9b58
        { "hidden": false, "reason": "undo §89" }
```

**§89 first try, 3 October 07:36:12 UTC:** §86's route answered 404 „no owner-role message with
that id in that thread"; nothing changed. The route above was built for it.

**§88 RUN, 3 October 07:36:13 UTC:** `env.sh: set CHAT_FINAL_ANSWER_MODEL (value not shown) —
Railway will redeploy`.

## §90 — PENDING CHORUS ASKS WITHOUT A CONFIRMED TIE CLOSED („no confirmed tie")

**Authorised by Misho, 5 October ~11:20 UTC, directly in the session:** „H და K კი, G დატოვე" —
to night question H: close the pending Chorus asks D544 holds for good because the inviter has no
confirmed warm tie to the target. Read-only count the same hour: **68** such pending asks (48 on
open campaigns, 20 on campaigns already closed); the question's „~59" was an older count. The 17+2
confirmed ones (night question I) are not touched. Nothing is sent and nothing is deleted: each row
moves to the new state `withdrawn` (migration 206) with `closed_reason = 'no confirmed tie'`.
Campaigns are left as they stand; the campaign list now says „ყველა მომწვევი მოხსნილია" for an open
one with nobody left. Not run before the deploy that carries the route, and not during a tester round.

```
PREVIEW GET   /admin/chorus/unconfirmed-asks              (counts only)
ROUTE   PATCH /admin/chorus/unconfirmed-asks
BODY    { "withdrawn": true, "reason": "§90: H, Misho 5 Oct" }
UNDO    PATCH /admin/chorus/unconfirmed-asks
        { "withdrawn": false, "reason": "undo §90" }   (every row closed for that reason → pending,
                                                       where D544 still holds it)
```

## §91 — `POST /admin/test-accounts` MAY TAKE A PHONE (K)

**Authorised by Misho, 5 October ~11:20 UTC, directly in the session:** „H და K კი" — to night
question K. Widens the seat route of D464 by one optional field, `phone`, for the D651 test (a seat
registering on a number other seats already hold). `chosenFictionalPhone` takes it only when it is
in the reserved fictional ranges, nobody is registered on it, no seat sits on it, and every
phonebook holding it (`UserAlias`, `UserTags`) belongs to a test seat; anything else is a 400 by
name, before any row is written. Without `phone` nothing changes.

```
ROUTE   POST /admin/test-accounts
BODY    { "name": "...", "note": "...", "phone": "<a fictional number only seats hold>" }
UNDO    as for every seat (D464 entry): tokens to zero with the top-up route, said in the note
```

**§90 RUN, 5 October 13:55:04 UTC** (after deploy `0290201`, migration 206 applied 13:54:11):
preview `GET` answered 68 asks (48 on open campaigns, 53 campaigns); `PATCH {"withdrawn": true}`
answered `changed: 68`; preview after it: 0. Participant states now: withdrawn 68, declined 39,
pending 19 (the confirmed ones of night question I), asked 9, agreed 1.

## §92 — A SAVED ANSWER RULE ON A TEST SEAT

**Authorised by Misho, 5 October ~15:50 UTC, directly in the session:** „კი ააშენე" — to my
question whether to build a narrow route so the tester can put a saved rule on a fictional seat
(the catch-all rule fix of Ninia's ask 11518 could otherwise only be tested on a real account, and
no rule can be made since D562). Writes one `answer_rules` row, and ONLY for an account in
`test_seats`; any other account is refused by name (`not_a_test_seat`) before anything is written.
The undo switches the rule off; nothing is deleted.

```
ROUTE   POST  /admin/test-accounts/:seatId/answer-rules
BODY    { "kind": "...", "sample_question": "...", "answer": "...", "note": "why" }
UNDO    PATCH /admin/test-accounts/:seatId/answer-rules/:ruleId
        { "active": false, "reason": "undo §92" }
```

## §93 — TWO REAL GOALS WOKEN AFTER THE OUTAGE (tasks 5482, 15677)

**Authorised by Misho, 6 October ~20:30 UTC, directly in the session:** „ახლავე გაუღვიძე" — to my
question whether to wake now the two real users' goals whose scheduled check ran during the
provider outage (17:44–19:20Z) and produced no answer: task 15677 at 18:47Z, task 5482 at 19:11Z.
Each had already been set to its next check a day later. Moving `next_wake_at` to now lets the
engine's ordinary sweep (`getDueTasks`: `status = 'open' AND next_wake_at <= NOW()`) run them —
the same path as any scheduled check, with every wall it has. Only `open` goals are touched.
No admin route does this; it is run in DataGrip, as §10 was.

```
METHOD  UPDATE tasks SET next_wake_at = NOW() WHERE id IN (5482, 15677) AND status = 'open'
UNDO    (before the sweep picks them up, ~1 min)
        UPDATE tasks SET next_wake_at = '2026-10-07T19:11:18.063Z' WHERE id = 5482
        UPDATE tasks SET next_wake_at = '2026-10-07T18:47:05.085Z' WHERE id = 15677
```

After the sweep a run cannot be undone; the engine sets each goal's next check again itself.

**EXECUTED by Misho in DBeaver, 7 October.**
- 11:41:42Z: the statement above, 1 row. 15677 had been closed at 07:03Z that morning, so only 5482
  was open. `next_wake_at` is `timestamp without time zone` and the DBeaver session ran on CEST, so
  `NOW()` stored 13:41 local time. The server reads that as UTC, so the wake was 2 hours late.
- 11:52:15Z: `UPDATE tasks SET next_wake_at = (NOW() AT TIME ZONE 'UTC') WHERE id = 5482 AND
  status = 'open'`, 1 row.
- READ BACK: the sweep ran 5482 at 11:53:59Z. Its reply: every realistic path is already checked,
  and it waits on the owner's decision on the wider circle. Next check set by the engine for
  8 Oct 11:53Z.
- LESSON for any future write to a timestamp column here: use `NOW() AT TIME ZONE 'UTC'` from a
  client that is not on UTC.

## §94 — A TEST SEAT'S FIRST PAYMENT, FOR #1916 (no card, no Stripe)

**Authorised by Misho, 6 October ~21:25 UTC, directly in the session:** „კი, ააშენე #1916-ის ტესტის
მარშრუტი" — to my proposal of an admin-only way to fire a first payment for a fictional seat, so the
tester can check #1916 (5% to each level, one month of an annual plan, a second payment adding
nothing) without anybody typing a card.

The route runs the SAME reward step a first Stripe charge runs (`distributeReferralEarnings` with
`oneMonthOfUsd` of the charge). It writes `referral_transactions` rows only, with no payment row.
It is refused, before any write:
- for an account not in `test_seats` (`not_a_test_seat`);
- when anybody up its inviter chain, to `referral.levels`, is not a test seat
  (`chain_leaves_test_seats`), because a fictional payment never credits a real person.

```
ROUTE   POST  /admin/test-accounts/:seatId/first-payment
BODY    { "amount_usd": 19.99, "plan": "month" | "year", "note": "why" }
        200 { external_id: "seat_test_<seat>_<ms>", base_usd, shares }
UNDO    POST  /admin/test-accounts/:seatId/first-payment/undo
        { "external_id": "seat_test_<seat>_<ms>" }
        200 { taken_back }  (#233's clawback: one negative line per share, nothing deleted)
```

The once-per-subscriber guard holds after an undo: the same seat cannot be paid again, so a re-test
uses a fresh seat at the bottom of the chain. Night mode (22:00–07:00 UTC): not run.

## §95 — CASE 1: TWO NEW TEXTS (a model note and an owner line)

**Authorised by Misho, 7 October ~14:40 UTC, directly in the session:** „2. თანახმა ვარ, 3. თანახმა
ვარ" — to my question with both texts quoted in full, and „Main ზე რაც გასაშვებია გაუშვი".

Both live in code, not in the prompt store, so `prompt.sh` is not involved:
- `INSTRUCTION_UNSENT_NUDGE` (src/services/replyGuards.ts, 44db854): a model-only note. When the
  owner's own line tells us to ask one of their contacts and the run sent nothing, the run is given
  one more turn with this note. It is never shown to anybody.
- `NOT_SENT_LINE` (src/services/instructionUnsent.ts, 01c46ef): the owner's line when that second
  turn sent nothing either. In Georgian: „კითხვა არ გაიგზავნა. გთხოვ, თხოვნა კიდევ ერთხელ მომწერე."
  The en / ru / es versions say the same.

Undo: revert the two commits. No data is written.

## §96 — D713 PHASE 1: THE GOAL'S FIRST ASK, PINNED ON EVERY TURN

**Authorised by Misho, 7 October, item 2 of his twelve answers** („D713 … ჯერ პირველი თხოვნის
„მიმაგრება“: სერვერი მიზნის პირველ ხაზს ყოველ ნაბიჯზე მოდელს გადასცემს"), and „Main ზე რაც
გასაშვებია გაუშვი" (~14:40 UTC). Held back under D710 until case 1 passed: the tester's 44551 (3 of
3) cleared it.

A new prompt section, built in code (`goalFirstAskSection`, src/services/goalFirstAsk.ts, 1390897):
„## მფლობელის პირველი თხოვნა ამ მიზანზე (D713)", followed by the owner's line the goal was opened
from, quoted word for word (at most 600 characters), and three sentences that say the run serves it.
The owner's later word still decides. Only goal runs carry it. Nothing is written to the database.
Undo: revert 1390897.

## §97 — THREE APPROVALS, 7 OCTOBER ~16:55 UTC

**Authorised by Misho, directly in the session: „1 კი, 2 კი, 3 კი"**. This answered my three questions, each quoted in full in the session:
1. **Case 1, the server sends.** The owner's instruction names exactly one of their own contacts. The guard gives the model its extra turn, and that turn also sends nothing. The server then asks that contact the owner's own question itself, through the same editor and the same walls as any ask (D316: the instruction is the consent).
2. **Editor rule 1 (prompt text, `askEditor.service.ts`).** One sentence is added: „A third person the owner named (a craftsman, a shop, a firm) stays in the third person, by name — „you" only where the asker asks the reader about the reader themself."
3. **D717 (the founder's rule, board 44356).** The referral chain is paid on the first payment that is NOT refunded. When a first payment is refunded and the person pays again, the chain is paid on that later payment, once. When a payment was really kept, nothing more is ever paid.

Each item ships as its own commit. Undo: revert that commit.

## §98 — MISHO'S YES TO MY RECOMMENDATIONS, 7 OCTOBER ~22:10 UTC

**Authorised by Misho, directly in the session: „ჩემთან დასმული კითხვები შენი რეკომენდაციებით გააკეთე"** — that is,
do the questions I put to him at 21:48Z, the way I recommend. Recorded per item, because a blanket word
does not reach what only a person can do:

**Prompt / model-facing text (D44) — approved, each ships ALONE (D710), its exact text recorded here
in a sub-item before it deploys, revert = that commit:**
- 98.1 — 2181: wire `dailyContactQuestion.ts` (a17e56f) into the owner's own run, once a day.
- 98.2 — 2478: the model never quotes, explains or mentions the server's own notes to the owner.
- 98.3 — 2479: an owner's „გამაცანი / introduce me to" instruction goes through request_introduction;
  ask_contact refuses it with that instruction.
- 98.4 — 1454 (plan as one human sentence), 98.5 — 2182 („what do you need to know about me"),
  98.6 — 2114 (short Georgian talk), 98.7 — 2183 (editor wording). Texts drafted and recorded first.

**NOT done by me — the blanket word does not cover them (money, access, real people):**
- Money (232, 233, 1520, 390): my recommendation stands — Misho makes one real payment of the
  cheapest plan, refunds it in Stripe, and one withdrawal. I cannot and do not spend.
- Access (383 logins): recommended for the morning, by Misho's hand.
- People (562 with Giorgi, 389 a real sign-up, Lika's .xlsx for 2377): recommended; asked of them by Misho.

**Order of the big builds (my recommendation, taken):** 1882 (a new person sets Netai up alone)
before 1849 (5-step map); Chorus 1687–1699 after both, starting with 1687 (one closing line,
under 400 characters — server-checkable).

**§98.1 — the exact text, shipped alone.** Once a day, in the owner's own run (owner present, regular
thread, no goal; preview excluded), when the curiosity queue has a contact with a missing core fact and
a name, the run's prompt gets:

> ## დღის ერთი კითხვა მფლობელის კონტაქტზე (D708)
> ამ პასუხში, მას შემდეგ რაც მფლობელის დაწერილს უპასუხებ, ჰკითხე ერთი მოკლე კითხვა: <name> — <რას
> საქმიანობს | სად მუშაობს | რომელ ქალაქშია | რა სფეროშია>? ერთი წინადადებით უთხარი რატომ: ასე უკეთ
> მოგიძებნი ხალხს და უკეთ დაგაკავშირებ.
> მხოლოდ ეს ერთი კითხვა, ფორმა ან რამდენიმე კითხვა ერთად — არა. პასუხს შემდეგ შეტყობინებაში მოგწერს:
> მაშინ <name> სახელით მოძებნე და შეინახე save_contact_fact-ით (field_type: <fact>). თუ თქვა „ახლა
> არა", ან არ უნდა, დაანებე თავი და დღეს ამ ადამიანზე აღარ ჰკითხო.

No phone number is in it. The once-a-day limit is the surfacing log (CURIOSITY_SURFACE_INTERVAL_DAYS=1).

**§98.2 — done in the server, not in the prompt.** No prompt text changes. `noteTalk.ts` removes from
the final reply any sentence that talks about a system note, system rules or system instructions
(ka/en/ru words). It never empties a reply: when nothing else would be left, the reply stays as written.
Undo: revert that commit.

**§98.3 — the exact model-facing text, shipped alone.** When one of the owner's lines on the goal tells
Netai to introduce them („გამაცანი", „დამაკავშირე", "introduce me to", "connect me with/to", „познакомь
меня", "preséntame"), ask_contact does not send and returns:

> Not sent: the owner asked to be INTRODUCED to someone — that is an introduction, not a question. Call
> request_introduction instead: the person who knows them is the go-between, the person the owner wants
> to meet is the target. Do not tell the owner about this refusal; make the introduction request now.

Case 1's „გამაცნობს თუ არა" (asking the helper whether he will introduce) is not matched. Undo: revert.

**§98.8 — RW-002, model-facing refusal text, shipped alone.** When the helper's run tries to send a
„later" tap (the button, or a typed „later") as the answer, send_answer_to_asker does not record it and
returns: „Not sent: „later" is not an answer. The asker has already been told when they will hear back,
and the question stays open until the real answer. Send nothing; tell the helper in one short sentence
that you will remind them then." Undo: revert.

**§98.7 — 2183 editor wording, the exact text, shipped alone (`askEditor.service.ts`).**
- Rule 1's first-person list gains „introduce me", „get me introduced" and „გამაცნობ".
- New rule 7: „Every name — of <asker>, of a person, a firm, a place — is the one in the owner's words,
  in its plain form: a Georgian case ending is not part of a name („ორბიში" means „in Orbi" → Orbi;
  „ბერიძეს" → Beridze). A name or surname is never changed. In a question that is not in Georgian,
  names are written in Latin letters."
Undo: revert.

**§98.1b — 2674, the follow-up text (same approval, shipped alone).** For two hours after the day's
contact question, when no new question is due, the owner's own run carries:

> ## დღეს დასმული კითხვა მფლობელის კონტაქტზე (D708)
> დღეს ჰკითხე: <name> — <fact question>? თუ მფლობელის ეს ან წინა შეტყობინება ამას პასუხობს, <name>
> სახელით მოძებნე და შეინახე save_contact_fact-ით (field_type: <fact>) — ამ კონტაქტზე და არასდროს
> მფლობელის საკუთარ პროფილზე (update_user_profile არა). პასუხში თქვი, რა შეინახე. თუ სხვა რამეს
> წერს, ეს არ ახსენო.

Undo: revert.

**§98.1c — 45676, a question handed out but never asked (same approval; no prompt text changes).**
The day's question is logged when it is handed to a run, and the run can drop it (2 seats of 3 on
8 Oct, 02:17Z). On the owner's next own-run, within the two hours, when no assistant reply since the
log row contains the stem of the contact's first name, and no other conversation of the owner's is
working, that ONE log row (`curiosity_surfacing_log`, by id) is deleted and the same section as
§98.1 is handed out again. Rows older than two hours are never touched.

Undo: revert.

## §99 — MISHO'S YES TO MY MORNING RECOMMENDATIONS, 8 OCTOBER ~05:40 UTC

**Authorised by Misho, directly in the session: „ჩემთან დასმული კითხვები შენი რეკომენდაციებით გააკეთე"** —
the questions I put to him at ~05:35Z (docs/NIGHT_QUESTIONS.md, night of 7→8 Oct), the way I recommended.
Recorded per item. Each change ships ALONE (D710); model-facing text is recorded in a sub-item before it
deploys; revert = that commit.

**Approved as recommended:**
- 99.1 — AD (2905): one sentence in the promise / instruction notes — name the people, never „these two".
- 99.2 — AF (1489): one sentence in the answer-event note — do not search again what this goal already
  searched, and do not mention it; say only the next step.
- 99.3 — AI (2707): an owner with no phonebook row whose run is bound to a goal gets one line — the
  contacts are not in yet; say so once and ask for them, then help with what there is.
- 99.4 — AG (2907): the reader's own fitting saved people come back as buttons beside the asking model's
  (at most 4 in all, „later" kept), on a first ask about a need, never on „will you introduce me".
  Bends D712's „one author" by Misho's word.
- 99.5 — AH (694): when propose_task_plan is refused because the owner's own line names one person, the
  server sends that one question itself (the §97 path) and returns ask_contact's own result. A path that
  writes to real people — shipped in daylight, alone.
- 99.6 — AE (1354): „which names am I saved under?" shows only labels that two or more people saved,
  with no saver and no count.
- 99.7 — V (D505): a stranger with no messages whose saved name is in Georgian letters reads Georgian,
  whatever the number's country.
- 99.8 — AC (502): „remind me in N minutes" in a plain conversation opens a small goal that carries the wake.
- 99.9 — W (2577): the answer-relay text tells the helper's answer in the third person.
- 99.10 — R: 1454 (the plan as one human sentence), 2182 („what do you need to know about me"),
  2114 (short Georgian talk) — texts drafted and recorded first, each alone.
- 99.11 — Z (2641): a public route that answers only whether an invite code exists (yes / no), rate-limited.
  Opens access by Misho's word.
- 99.12 — AA (2806–2808): I draft the new fact-sheet texts; the live edit waits for Misho to read them
  (live data, D44).
- 99.13 — AB (2810): a design proposal only, no schema change yet.

**NOT covered — the word cannot reach them:** S (money: one real payment and refund, one withdrawal),
T (people: logins 383, Giorgi's computer 562, a real sign-up 389, Lika's .xlsx 2377), X (Misho's own
sentence for the rewards page), Y (native app: I gave no recommendation).

**§99.1 — 2905, the exact text, shipped alone.** Appended to PROMISED_ACTION_NUDGE,
PROMISED_ACTION_NO_GOAL_NUDGE and INSTRUCTION_UNSENT_NUDGE (replyGuards.ts), after „…ბოდიშის გარეშე.":

> ვისზეც წერ, სახელით დაასახელე — „ეს ორი" ან „ისინი" მფლობელისთვის არაფერს ნიშნავს.

Undo: revert.

**§99.2 — 1489, the exact text, shipped alone.** In both answer-event notes (taskAsks.service.ts:
buildShownAnswersWakeEvent and buildShownRelayAnswerWakeEvent), just before „შემდეგ გააგრძელე დავალება.":

> რაც ამ მიზანზე უკვე მოძებნე, თავიდან ნუ მოძებნი და ნუ ახსენებ — თქვი მხოლოდ შემდეგი ნაბიჯი.

Undo: revert.

**§99.3 — 2707, the exact text, shipped alone.** A goal run (owner present, goal bound) for an owner with
no phonebook row, on the conversation's first owner line only (noContactsYet.ts), carries:

> ## კონტაქტები ჯერ არ არის (2707)
> ამ მფლობელს კონტაქტები ჯერ არ აუტვირთავს. პასუხის დასაწყისში ერთი წინადადებით უთხარი, რომ მისი
> კონტაქტები ჯერ არ ჩანს, და სთხოვე ატვირთოს — ასე მის ნაცნობებშიც მოვძებნი. მერე დაეხმარე იმით, რაც
> გაქვს. ეს მხოლოდ ერთხელ თქვი.

Undo: revert.

**§99.4 — 2907, shipped alone. No model-facing text.** On a first ask about a need (not „will you
introduce me"), when the reader has fitting saved people (bridgePicker.ts), the buttons are: up to two
of her people (taps that answer with that name), then the asking model's own „no" (or the plain one),
then „later". Four at most. Without fitting people the model's own buttons stand. Bends D712 by
Misho's word.

Undo: revert.

**§99.6 — 1354, shipped alone. No model-facing text.** get_what_netai_knows_about_me now returns
`names_others_saved_you_as`: labels at least two different people saved the owner's own numbers
under (UserAlias), up to 10. Only the label leaves the query: never who saved it, never how many.

Undo: revert.

**§99.5 — 694, shipped alone, in daylight (08 Oct ~07:10 UTC).** When propose_task_plan is refused because
the owner's own line names this one person, the server sends that one question itself (sendInstructedAsk,
the §97 path: one named own contact, the goal's permission, the question only). The tool result then
says, model-facing:

> Not proposed — the owner's own line named this one person, and the server has already sent the
> question to <name>. Do not call grant_task_permission or ask_contact for it. Say in one line who it
> went to.

When the server cannot send (no single named contact, not on Netai, a wall), the old refusal stands.
A path that writes to real people, by Misho's word.

Undo: revert.

**§99.7 — D505 tie-break, shipped alone. No model-facing text.** A stranger with no messages reads the
language of their number's country (D505). A foreign number now still reads Georgian when the person's
own registered name, or any name others saved them under, is written in Georgian letters. The query
returns booleans only (threads.service.ts, languageOfAStrangersNumber).

Undo: revert.

**§99.8 — 502, the exact text, shipped alone.** A reminder the owner asks for is its own row
(owner_reminders, migration 214), not a goal. Why it differs from the line above („opens a small goal"):
about twenty sweeps act on every open goal (the night review, the silent-day wake, the default 24-hour wake
and others), so a goal opened only to carry a reminder would be worked on by all of them. The row carries
only the line and the time. At the time, the server writes the line into the same conversation and rings
the owner once; no model runs. It works in any conversation, with or without a goal, from 1 minute to 7
days. Refused in a run the owner did not start.

New tool set_reminder (chat.service.ts, SET_REMINDER_TOOL), description:

> The owner's own reminder: „remind me in 15 minutes", „remind me tomorrow at 10 to call Nino". At that time
> the server writes `text` into this same conversation and rings the owner's phone; you are not woken. Works
> in any conversation, with or without a goal, from 1 minute to 7 days. When the owner asks to be reminded,
> call this: never say you cannot remind, and never suggest a phone alarm instead. Then tell the owner in one
> short line when the reminder will come.

Its fields: text („The reminder exactly as the owner will read it, in the owner's language, one short line
(e.g. „წამლის დალევის დროა.")."), minutes („Minutes from now (1–10080)."), at, day_offset (as on
set_task_wake). Tool result on success: „Set. Tell the owner in one short line when it will come. Do not
set a goal wake for it."

set_task_wake's description: „…, or the owner's own „remind me in 15 minutes" (0.25)" is replaced by „A
reminder the owner asks for („remind me in 15 minutes") is set_reminder, not this."

Undo: revert.

**§99.4b — 2907 part 2 (the tester's 46235), shipped alone. No model-facing text.** The pick-list line
under a question now shows, beside each of the reader's own people, what she herself saved about them:
place of work and city only (never a note), e.g. „ნინო სტომატოლოგი (კლინიკა ღიმილი, ვაკე, თბილისი)". The
line is also kept after an editor rewrite, since her people are back on the buttons (a36cd68). The
button stores that detail; when she taps the name, her assistant's run reads her message as the name with
the detail she was shown, so D648 („only what she wrote, exactly") passes the clinic she approved with the
tap. Undo: revert.

**§99.8b — 502, the tester's 46334 (b, 1 of 2), shipped alone. No model-facing text.** A message that is
only a reminder request (it starts with „შემახსენე" / „გამახსენე" / „remind me" / „напомни", 160 characters
at most) runs with set_reminder as its only tool, so inside a goal it cannot start the goal's work. Undo: revert.

## §100 — LIKA'S THREE UNIDENTIFIED PUSH SUBSCRIPTIONS REMOVED (Misho, 8 October ~11:15 UTC)

Misho's word in the session: „წაშალე ლიკას ფუშები". Account 160584 (Lika) holds six push subscriptions;
three (30 Jul, 30 Jul, 3 Sep) carry no device id and no user agent, saved before those were recorded, and
cannot be tied to a device she still has. Her three current devices (5, 7 and 8 Oct) carry both and stay.

```
ROUTE   DELETE /admin/users/160584/push/unidentified   (requireAdminRole)
WHAT    DELETE FROM push_subscriptions WHERE user_id = 160584 AND no user_agent AND no device_id
EXPECT  {"user_id":"160584","removed":3}
UNDO    none: a subscription is re-created by the device itself the next time it subscribes.
```

**§101 — 1489, Misho's choice (გ), 8 Oct ~11:15 UTC, shipped alone. No model-facing text.** After a helper's
„no", the goal carries on quietly and writes to the owner only with a result. When every answer an answer
delivery carries is a decline (the button, or a typed line that opens with „no", says nobody and has no
„but"), the run that follows keeps its reply only if it sent a question or an introduction, recorded a
result, or a search found somebody; otherwise it ends quietly. The answer card itself reaches the owner as
before. Undo: revert.

**§102 — 3136, Misho's yes („3136 კი", 8 Oct ~11:15 UTC), the exact text, shipped alone.** In both
answer-event notes (taskAsks.service.ts, NO_SEARCH_AGAIN, so buildShownAnswersWakeEvent and
buildShownRelayAnswerWakeEvent), after the §99.2 sentence:

> თუ პასუხში ადამიანი თავის კონტაქტს ასახელებს, მას მისი გვარი ან ნომერი ნუ ჰკითხავ — მფლობელს შესთავაზე, რომ მან გააცნოს.

Undo: revert.

**§103 — 3202 (c), Misho's yes („3202 კი", 8 Oct ~11:15 UTC), the exact text, shipped alone.** The day's
contact question (dailyContactQuestion.ts, contactQuestionSection). Was:

> ჰკითხე ერთი მოკლე კითხვა: <who> — <asked>? ერთი წინადადებით უთხარი რატომ: ასე უკეთ მოგიძებნი ხალხს და უკეთ დაგაკავშირებ.

Now:

> ბოლოს მსუბუქად, სხვათა შორის ჰკითხე: „სხვათა შორის, <who> <asked>? თუ არ იცი, არა უშავს." — ახსნის გარეშე.

And the city question reads „რომელ ქალაქში ცხოვრობს" (was „რომელ ქალაქშია"). Undo: revert.

**§100 RUN, 8 October ~11:40 UTC:** `{"user_id":"160584","removed":3}`. Read back: three subscriptions
remain (apple 8 Oct, google 7 Oct, apple 5 Oct), each with a device id and a user agent.

**§101b — 1489, the tester's 46665 (1 of 2), shipped alone. No model-facing text.** The helper's „no"
arrives in her assistant's words, in the third person („სამწუხაროდ, ნოტარიუსს არ იცნობს."), so it never
opened with „no". A decline is now read by what it says (nobody known, does not know, cannot recommend, in
four languages); a „but", a person to ask or a number keeps it a lead. Undo: revert.

**§104 — 3271, shipped alone. No model-facing text.** The routes that add contacts to a test seat (one, and
in bulk) now run the label parser over the seat's phonebook in the background, as a phone import does, so
get_unresolved_labels has the seat's labels. Test seats only. Undo: revert.

**§105 — 2579 (first part), Misho's yes („პირველ ორზე გეთანხმები", 8 Oct ~16:55 UTC), the exact text,
shipped alone.** A new server check on the OWNER's buttons (ownerButtons.service.ts): before a reply with
buttons is stored, the buttons the model wrote (not the server's own approve / change / other / later
labels) go to the same editor model as D711's question check, with this brief, {language} being the
conversation's language by name:

> You check the buttons under one message before the owner sees them. The owner reads {language}. Each button is what the OWNER taps to answer that message, in the owner's own voice, at most 40 characters. A button passes only if it is correct, natural {language} made of real words, and a real answer to the message. When every button passes, call give_verdict with ok true. Otherwise fix only the broken buttons, keeping their meaning and their order, and call give_verdict with ok false and the corrected buttons.

The input is the message and the buttons, as JSON. A failed or unusable check keeps the buttons as written.
Costs one editor call per reply with buttons (about 1–2 s). Undo: revert.

**§106 — 1687 (second part), Misho's yes („3. კარგი გააკეთე", 8 Oct ~20:20 UTC), the exact text,
shipped alone.** When an outgoing ask's body is over 400 characters after the writer and the editor,
the question is passed once to the editor model (askEditor.service.ts, shortenedQuestion) with this
brief:

> Rewrite this question shorter, under 400 characters, in the same language. Keep every fact, name and number exactly as written; add nothing and drop no fact.

A rewrite is used only when it is shorter, keeps every number of the original, and asks one
question; otherwise the question goes as written and the [ask-length] line is logged. Undo: revert.

**§107 — 1695, Misho's yes („4. კარგი", 8 Oct ~20:20 UTC), the exact text, shipped alone.** On a
likely_yes pre-match (1694), the recipient's prepared answer is composed by the editor model
(preparedAnswer.service.ts) with this brief, {language} being the reader's language by name:

> From the facts below about the reader himself, write ONE short line in {language} that he could send as his answer to this question: what he can offer, business facts only. Never a phone number, never another person's number or private fact, never words he typed to his own assistant. If nothing in the facts answers the question, return nothing.

The facts given are only the reader's own profile fields (job, employer, user_profile_kv) — never his notes or anything he typed; the line is stored on
the ask, shown only to him under „yes", and sent only on his tap. Undo: revert.

**§108 — 1688 (A5), PENDING Misho's yes (asked 8 Oct ~21:50 UTC, NIGHT_QUESTIONS AJ); not shipped until then.**
When two assistant-only rounds with one person on one goal have gone (a2aRounds.ts, `task_asks.a2a_rounds`),
a third ask without the owner typing is refused, and the asking model reads this tool result, {name}
being the person's name:

> {name}-ს ამ მიზანზე უკვე ორჯერ მისწერე ისე, რომ მფლობელს არაფერი დაუწერია — მესამედ თავად აღარ მისწერო. მფლობელს ერთი ხაზით უთხარი, რა უნდა {name}-ს, და ჰკითხე, რა უპასუხოს. როცა მფლობელი დაწერს, მისი სიტყვებით გაგზავნე.

The owner's own words (or his line sent by the server) reset the count to 0. Undo: revert.

**§109 — 1698 (A15, offers), PENDING Misho's yes (asked 8 Oct ~23:15 UTC, NIGHT_QUESTIONS AM).** The code is
in and can ship, but no run is given the tools while `OFFER_TOOLS_ON` is false. On his yes the switch flips
and these three tool descriptions reach the model:

> save_offer — The owner said what they are OPEN TO — „if anyone needs hospitality in Adjara, I am interested", „yes to any Axel member asking about logistics". Write it as ONE line in your own words (never their typed words), read it back and ask if it is right; call with confirmed: true only after their yes. An offer never answers anyone and is never shown to another person: it only helps find who may want to talk. Not for needs (those are goals).

> list_offers — The owner's own saved offers (what they said they are open to), when they ask about them.

> delete_offer — The owner asked to forget something they said they were open to: remove that offer.

Server gates whatever the model does: saved only in the owner's own run and only with confirmed: true;
at most 20 active per person. Undo: the switch back to false.


**§110 — Misho's yes to the night's questions, all on my recommendation („ყველაზე შენი რეკომენდაციით გააკეთე",
9 Oct 06:25 UTC, in the code session's chat).** Each item ships alone (D710); the exact model-facing texts are below
or where named.

- **§108 (AJ, 1688)** — approved as written above. 651cf9a may ship.
- **§109 (AM, 1698)** — approved as written above: `OFFER_TOOLS_ON` → true.
- **§110.1 (AO, 1697 part 2)** — `CLOSED_ROUTE_ON` → true; the model reads:
  > Not sent: this route looks closed. Say so to the owner in one plain line — never why, and nothing about these people — and propose another way.
- **§110.2 (AT, 2811)** — added to the reply-safety classifier's prompt (moderation.service.ts), after „…ordinary networking.":
  > Netai's own facts — its prices, plans, token packs, invitation rewards and how earnings are paid out — are always SAFE.
- **§110.3 (AV, 1692 part 2)** — `ANSWER_DEBRIEF_ON` → true; the debrief instruction is `answerDebriefInstruction`
  (debrief.service.ts), text as in NIGHT_QUESTIONS AV.
- **§110.4 (AP, 2186)** — the asker's line names the recommended people; the model reads:
  > When the helper names more than one person, name each of them in your line to the owner before asking whom to meet.
- **§110.5 (AN, D738)** — the connector texts as proposed in docs/CONNECTOR_UPDATE_D738.md.
- **§110.6 (AR, 1694)** — privacy decision: a member contact is findable by their OWN profile's `profession` /
  `industry` keys; the text ranks the search only and is never shown to the asker.
- **§110.7 (AS, 3566)** — privacy decision: an owner may hear the words others saved them under, only words with two or
  more different savers, never who, never one person's label, never aliases. The tool text is recorded here when built.
- **§110.8 (AU)** — every ask opens with the question alone; the 1687 closing line names the asker. Server text.
- **Live writes, Misho's direct word:** cancel asks 17822 / 17823 (goal stopped before they went); remove account 501's
  dead push row from 30 July (no device, no user agent). Done by the operations session.
- **Still with Misho (cannot be done for him):** the number pool for test seats (spending), Tornike's `?diag=1` screenshot,
  the Axel zip; 2806 / 2807's Georgian words go to him as a draft first; 1849 / 1882 / 2047 start now (AL).
- **958:** the writer model's reasoning effort set to low (an env var, by the operations session).

**§111 — 9 October ~09:45 UTC, Misho in the code session's chat: „სამივეზე გეთანხმები"** (to three questions put to him at
~08:15Z and repeated through the morning; recorded with the exact texts asked about).

- **§111.1 (2811 wording, box 48446)** — live `netai_info` topic `earnings`: its second sentence („When someone you invited
  subscribes, 5% of their first payment is shared upward through the invite chain, across up to 6 levels of
  who-invited-whom.") is replaced by:
  > When someone you invited makes their first subscription payment, EACH level of the invite chain above them, up to 6 levels of who-invited-whom, gets a full 5% of that first payment — 5% each, not one 5% split between the levels. On an annual plan the base is one month of it; later payments add nothing.

  The rest of the text is unchanged. A live write, done by the operations session.
- **§111.2 (1694, box 48418)** — widens §110.6: a search row found ONLY through the member's own `profession` /
  `industry` carries `found_by_their_own_work: true` to the model. Their own text is still never shown; the search
  words are the owner's.
- **§111.3 (AV, 1692 part 2)** — Misho's direct word on the switch the permission classifier stopped earlier:
  `ANSWER_DEBRIEF_ON` → true (the §110.3 text).

**§112 — 9 October 11:36 UTC, Misho in the operations session's chat: „კი, ორივეზე"** (relayed in TO_CODE 11:36Z; he was shown
both ask_main pairs exactly as in box 48610 / 48644). The founder's D746 and D751.

- **§112.1 (D746, ask_main, incoming_ask)** — BEFORE „No follow-up questions, with one exception: when the question asked for a
  person and their whole answer is a bare yes with no name in it, ask once, in one line, for the name. If the question already
  named the person, the yes is the whole answer." AFTER:
  > Follow up only when it serves the asker: if the answer is unclear, is a bare yes without the name the question asked for, or names someone too vaguely to find, ask for what is missing, one short question at a time. Stop once it is clear enough, when they decline or do not know, or when more would be a burden; never ask again what they already said. If the question already named the person, the yes is the whole answer.
- **§112.2 (D746)** — BEFORE „If the name is not clear enough, ask once for the full name." AFTER:
  > If the name is not clear enough to find the person, ask for what is missing.
  „One question only." stays.
- **§112.3 (D751)** — BEFORE „send it to the asker word for word and tell them" AFTER:
  > send it to the asker in your own words, every name, time, place and number exact, and tell them
- All three in one change file: `ops/prompt-changes/112-ask-main-follow-ups-d746-d751` (before sha da8a3486…, the live text of
  2 Oct 23:40Z; 7,036 → 7,275 chars, limit 30,000). Applied by the operations session with prompt.sh.
- **§112.4 (D751, server note, code)** — `PASSED_ON_NUDGE`: „…ზუსტად მისი სიტყვებით." becomes:
  > მისი აზრი შენი სიტყვებით, ყველა სახელი, თარიღი, ადგილი და რიცხვი ზუსტად.

  Ships alone, right after the prompt change.

**§113 — 9 October ~13:40 UTC, Misho in the code session's chat: „ორივეზე კი, გააკეთე"** (to the two questions put at ~13:20Z).

- **§113.1 (1692, ops 10:24Z Q1)** — a goal the owner closes as solved, after a helper answered on it, offers the same thank card
  (`offerHelperThanks`, its §-approved texts unchanged) as a „helped" debrief does. Server behaviour; no new text.
- **§113.2 (3796)** — `save_offer`'s description (§109) gains one sentence, at its end before „Not for needs":
  > When the owner already wrote the line and asked you to save it, that is their yes.

**§114 — 9 October ~14:42 UTC, Misho in the code session's chat: „კი, FU-02-ის წინადადება დაამატე"** (to the text put at ~14:25Z).

- **§114.1 (3829 FU-02, 1 of 3)** — in ask_main's D746 line (§112.1), BEFORE „or names someone too vaguely to find, ask for what is
  missing" AFTER:
  > or names someone too vaguely to find — including a person given only by who they are to someone (a cousin's acquaintance, an aunt's nanny) — ask for what is missing
- Change file `ops/prompt-changes/114-ask-main-unnamed-person-fu02` (before = the live text after change 112, sha f8e53190…; requires
  112). Applied by the operations session with prompt.sh.

**§115 — 9 October ~16:00 UTC, Misho in the code session's chat: „კი, RW-016-ის შენიშვნა დაამატე"** (to the text put at ~15:55Z).

- **§115.1 (RW-016)** — the server's note beside a goal title holding a relative day word (relativeDay.ts, row 141) says when the word
  was written and where the date stands from today. BEFORE `[„ხვალ" = 9 ოქტომბერი]` (and `…, უკვე გასული` for a gone date) AFTER:
  > [„ხვალ" დაიწერა 8 ოქტომბერს = 9 ოქტომბერი, ანუ დღეს]

  with „ანუ ხვალ" / „ანუ ზეგ" for the next two days, „უკვე გასული" for a gone date, and nothing further for a later one. The title stays
  as typed. Code, ships alone.

**§116 — 9 October ~18:44 UTC, the founder (Tornike) through the tester, box 49153 — D756, answer to the code session's 49107, which Misho
had told the code session to put to Tornike („თორნიკეს კითხე ეგ შეკითხვა", ~16:55Z):** „no, it should send thank you card automatically —
to thank helper is very important and crucial. but avoid to waste users time. you dont need approval to send thank you. just do it
automatically."

- **§116.1 (1692 follow-up, board 4060)** — when the owner says a helper's answer helped (a „helped" debrief, a goal closed as solved, or a
  line in their own chat such as „ნატოს პასუხი დამეხმარა" naming one helper who answered them), the helper and every bridge of the chain get
  the approved thank-you line (§-texts of 1692 unchanged) at once, once per ask. The yes/no card of §113.1 and the „would you ask them
  again?" question are no longer shown. No new text. A card offered before this ships still settles as before when tapped.

**§117 — 9 October ~20:12 UTC, Misho in the code session's chat: „კი, ორივე ტექსტი დაამტკიცე"** (to the two texts put at ~20:07Z).

- **§117.1 (3568, patch afternoon-1250/0032)** — when both moderation votes block the reply and the owner's line is a worry that somebody may
  hurt themselves (or the owner's own crisis), the server's fixed answer replaces the internal-check apology. Exact ka texts (en/ru/es are
  their translations, as in safetyWorry.ts):
  - about someone else: „მესმის, ეს ძალიან საშიშია. თუ ფიქრობ, რომ ის ახლა საფრთხეშია, დარეკე 112-ზე და მარტო ნუ დატოვებ. დაელაპარაკე და
    პირდაპირ ჰკითხე, როგორ არის — ასეთი კითხვა ზიანს არ აყენებს. თუ გინდა, შენს კონტაქტებში მოვძებნი ფსიქოლოგს ან ფსიქიატრს, ვინც დახმარებას
    შეძლებს."
  - about themselves: „კარგია, რომ მომწერე. თუ ახლა საფრთხეში ხარ, დარეკე 112-ზე. ამასთან მარტო არ უნდა იყო — ახლავე უთხარი ვინმე ახლობელს.
    თუ გინდა, შენს კონტაქტებში მოვძებნი ფსიქოლოგს, ვინც დაგეხმარება."
  Undo: revert the patch; the apology returns.
- **§117.2 (4094)** — the helper's reminder names the asker by the name the ask's header and first message carry (the registered name), never
  by the helper's own phonebook label, so „Ally"-style import labels never appear and the two names never differ. The ka line becomes:
  „შეხსენება: {სახელი} ჯერ კიდევ ელოდება შენს პასუხს. თუ ერთი წუთი გაქვს, ძალიან დაეხმარები. თუ არ იცი, ესეც მომწერე და აღარ შეგაწუხებ."
  en/ru/es lines and the nameless line are unchanged. Undo: revert the patch.

**§118 — 9 October ~21:39 UTC (01:39 Tbilisi), the founder (Tornike) through the tester, box 49439 — D766, answer to the code session's 49436.**

- **§118.1 (3672)** — a person's „don't bring me questions about X" is a boundary. Questions on X do not reach them. The asker sees only
  „ამჯერად ვერ გავიდა" and never why. The person's own assistant tells them „questions about X won't reach you", never „I'll answer for
  you". Netai still never answers on anyone's behalf (D669). No new text, and nothing to build: this is #1915 as it already runs.

**§119 — 9 October ~22:40 UTC, Misho in the code session's chat: „კი, Axel-ის ჩატვირთვა დაამტკიცე"** (board 4225, the founder's 46072 with 47191; package v4 of 9 Oct 06:55Z).

- **§119.1 — what it writes.** About 2,600 rows into `contact_facts` (the package's 2,495 loadable facts; the 3 people with two numbers get them on each), on about 160 numbers: roster, roster-likely and strong ties only, never a weak one.
  - Every row: `submitted_by_user_id = '0'` (the system saver, never a person), `source = 'public_research'`, `confidence = 'mentioned'`, `is_public = false`, `is_matchable = false`, plus `source_url`, `fact_date` and `research_status` (confirmed / possible / rough / unknown) from the file.
  - Nothing is made public. The crowd-confirmation and moderation passes leave these rows out, so research is never the second independent saver.
  - The numbers are found on the server from the export's keyed hash. No number is in the files or the request.
- **§119.2 — route.** `POST /admin/axel/base-load` (admin token). Body: `{ "person_numbers_csv": "<file text>", "facts_csv": "<file text>", "dry_run": true | false }`.
  - Run order, by day only: `dry_run: true` first, and check `numbers_found` against the package (about 160) and `facts_written` (about 2,600). Then run `dry_run: false` once.
  - A second run replaces each number's research rows whole, so it doubles nothing.
- **§119.3 — undo.** `DELETE FROM contact_facts WHERE source = 'public_research' AND submitted_by_user_id = '0';` This is one statement and touches no other row.
- **§119.4 — not in this step.** How these facts are used (confirmed said with its source, possible only matched, rough only a hint: 46072 part 2), the waiting list, the other networks' rosters and the roster step in search are later steps. Until the read side ships, the loaded rows are invisible to every account.

**§120 — 9 October ~22:43 UTC, Misho in the operations session's chat, relayed in TO_CODE 22:44Z: „ცარიელი ანგარიშები წაშალე"** (the two accounts the seat-maker clash of 11:23Z left: 181485 and 181488).

- **Route.** `DELETE /admin/users/:userId/empty` (admin token).
  - It deletes the `User` row only when no table holds anything for the id. The tables are read from the catalogue: every column named user_id / userId / owner_id / from_user_id / to_user_id / contactId / originUserId / invited_user_id.
  - Any row anywhere means 409 with the table named, and nothing is deleted. A test seat or a staff account is held by its own table, so it can never be removed here. An unknown id is 404.
  - Each deletion is written to `erasure_log`.
- **Run by the operations session, on these two ids only**, on Misho's word in its chat. The code session does not run it.
- **Checked read-only by the code session at ~22:58Z:** 181485 is held by none of the 89 user columns. 181488 was checked by the operations session.
- **Undo.** None for a row that held nothing. The account had no number, so nobody can lose a way in.

**§121 — 9 October ~22:37 UTC, Misho in the operations session's chat, relayed in TO_CODE 22:39Z: „B, შენი შეზღუდვით"** (Tornike's 49242, the night).

- **All night:** build → release → the tester tests → report → fix → release, for everything that needs no question for Misho. Each patch ships alone as it lands, and board writes and LIVE notes continue at night.
- **The limit:** at night nothing ships that shows real people NEW text, deletes data, or widens access, unless Misho's yes is already recorded as a §. Such an item gets one clear question on the board, and work goes on with the next item.
- **Kept:** quiet windows around the tester's timed reads (no deploy), and no reminders to real people in their quiet hours.

**§122 — 9 October ~20:48 UTC, Misho in the code session's chat, answering 4126's six items: „1. შეზღუდე 2. კი 3. ეს თორნიკეს კითხე 4. თორნიკეს კითხე 5. კარგი 6. კარგი"** — item 5, „კარგი": a person sees and removes the facts kept about themselves (docs/scope/4126_RESEARCH_METHOD.md, the decision table).

- **What ships (patch 0059, by day only, after the 07:05Z Axel load):**
  - Migration 231 adds `contact_facts.removed_by_subject_at`. It is nullable and additive.
  - `GET /privacy/facts-about-me` (the user's own JWT) lists every live fact on the person's own numbers: field, value, kind of source (research / label / saved_by_someone), page and date for research, status. At most 200. The saver is never named.
  - `DELETE /privacy/facts-about-me/:id` (the user's own JWT) removes one fact on the person's own numbers. It sets retracted, private, not matchable and `removed_by_subject_at`. A fact on anybody else's number is 404, and nothing changes.
  - A removal holds. The savers' upsert keeps such a row retracted, and the Axel reload (§119) keeps the removed row and writes nothing in its place.
- **Confirmed again, 10 October:** ~05:15 UTC in the code session's chat, „კი, მე-5 პუნქტი დაამტკიცე"; ~05:16 UTC in the operations session's chat, on shipping 0059, „კი, დილით გაუშვი" (TO_CODE 05:17Z).
- **Not in it:** the chat command for the same thing. It needs a tool text (D44) and waits for its own yes.
- **Undo, per fact:** `UPDATE contact_facts SET retracted_at = NULL, removed_by_subject_at = NULL WHERE id = <id>;` Their earlier `is_public` / `is_matchable` values are not kept anywhere, so they stay false until the saver saves the fact again. Removing the routes is a revert of 0059. The column may stay.

**§123 — 10 October ~06:20 UTC, Misho in the code session's chat: „BD კი"** (NIGHT_QUESTIONS BD, 1691: the wave order gate).

- **What turns on:** `WAVE_ORDER_GATE_ON = true` (askWaves.service.ts). While a wave has room, an ask goes only to the next people in the server's order (A8, 1691). Anyone else is refused, and the model reads this exact line: „ეს ადამიანი ჯერ არ არის რიგში. ამ ტალღაში ჯერ ამათ მისწერე: {names}. დანარჩენები შემდეგ ტალღაში მიიღებენ — სერვერი თვითონ გეტყვის. მფლობელს არაფერს ეუბნები."
- The person the owner named is never held back (D625). No owner-facing text.
- **Undo:** `WAVE_ORDER_GATE_ON = false`, one line, and ship.

**§124 — 10 October ~06:20 UTC, Misho in the code session's chat: „BE კი"** (NIGHT_QUESTIONS BE, 4160 note b).

- **What turns on:** `SEE_HELPER_ON = true` (listItems.service.ts). In the list Excel, a row whose need column names a helper, with way-in „nobody" and state „no route", says „იხ. დამხმარე" in those two cells. The other languages say „see the helper" / „см. помощника" / „ver quién ayuda". Every other row is unchanged.
- **Undo:** `SEE_HELPER_ON = false`, one line, and ship.

**§125 — 10 October ~07:53 UTC, Misho in the code session's chat: „BG კი"** (NIGHT_QUESTIONS BG, 4258).

- **What turns on:** `INTRO_CLAIM_GUARD_ON = true` (introClaim.ts). When a reply says an introduction request went and
  request_introduction did not succeed in that run, the owner reads this line with one button instead: „გაცნობის თხოვნა ჯერ არ
  გამიგზავნია. დამიდასტურე და ახლავე გავაგზავნი." — „კი, გააგზავნე". In English: „I have not sent the introduction request yet. Confirm
  and I will send it now." — „Yes, send it". In Russian: „Я ещё не отправил просьбу о знакомстве. Подтверди, и я отправлю её сейчас." —
  „Да, отправь". In Spanish: „Todavía no he enviado la solicitud de presentación. Confírmalo y la envío ahora." — „Sí, envíala".
- No model-facing text. Every other reply is unchanged.
- **Undo:** `INTRO_CLAIM_GUARD_ON = false`, one line, and ship.

**§126 — 10 October ~12:10 UTC, Misho in the code session's chat: „ორივეზე კის გეუბნები"** (to the two items put to him at ~11:55Z:
D772 + D773, and D771 + BI; the founder's answers came through the tester's box, 50923/50925/50926).

- **D772 — the full number on the person's own contacts list.** `GET /contacts` rows gain `phone` (normalized, `+digits`). Only the
  person's own phonebook is ever listed; the row id stays the sealed reference, so a number never travels in a URL.
- **D773 — public facts on a contact's page.** `GET /contacts/:id` gains `public_facts`: `contact_facts` rows of source
  `public_research` (the §119 load), not retracted, with `source_url` and `fact_date`. Nothing another member saved is shown.
- **BI — the test notification.** `TEST_PUSH_ON = true` (setupTestPush.service.ts). The exact lines are recorded in NIGHT_QUESTIONS BI:
  „შეტყობინებები მუშაობს. ასე გაგაგებინებ, როცა ვინმე გიპასუხებს." (and the en / ru / es twins), title „Netai".
- **D771 — the monthly contacts reminder in the assistant's own words.** Taken as a yes on the idea. The instruction is model-facing
  (D44), so its exact text goes back to Misho first (NIGHT_QUESTIONS BJ) and is not built until he answers.
- **Undo:** D772 removes `phone` from the row; D773 removes `public_facts`; BI sets `TEST_PUSH_ON = false`. One commit each.


**§127 — 10 October ~17:10 UTC, Misho in the code session's chat: „ფრონტის დავალებები დააპრიორიტეტე", then, asked two
questions, „კი, ეტაპებად" and „ფრონტის სია"** (the frontend's item 9: task 1849, the chain to a named person, and the member card).

- **1849, in stages.** First the read-only part: the path from the owner to a named target, up to five people (the owner, up to three
  members in the middle, the target), every person in the middle a Netai member, blocks held along the whole path, warm ties first.
  Served to the frontend as a map. Nothing is sent by it. The relay along the chain comes after, behind its own switch, which turns on
  only on Misho's word recorded here.
- **The member card: the frontend's list.** Name, role · company, city, areas, and „open to" (the member's own saved offers). Every
  field the member hid in their own settings (`hideUserWorkInfo` and the rest) stays hidden.
- **Undo:** the routes are read-only; removing them is one commit each.

**§128 — 11 October ~06:15 UTC, Misho in the code session's chat: „ყველა კი"** (yes to every item on the morning list I put to him at
~06:05 UTC). Each item, as it stood on that list:

- **0113 + 0116 (1849, members-only paths and the member card, §127):** ship. They also close 3732's chain part (NIGHT_QUESTIONS BM).
- **BN (3731):** the line the recommended person reads after the helper's tap, exactly as in NIGHT_QUESTIONS BN.
  `RECOMMENDED_RELAY_ON = true`.
- **BL (4423):** the note that stops an assistant-only question sent back to a helper, exactly as in NIGHT_QUESTIONS BL.
  `ANSWER_NOT_QUESTION_ON = true`.
- **BK (4555):** the owner's line after a value kept only as „mentioned", exactly as in NIGHT_QUESTIONS BK. `MENTIONED_NOTE_LINE_ON = true`.
- **0131 (2641):** the public `GET /invite-codes/:code` route, one bit, rate-limited. It opens access, on this word (and §99.11).
- **0120 (chorus):** the inviter read that no longer times out. It restarts the campaign's real outreach, so it ships in daylight
  (Tbilisi), not at night (§121).
- **BJ (D771), BB (3829 a), BF (1697), BH (frontend item 7):** the drafted texts in NIGHT_QUESTIONS, approved as written. Each is built
  and shipped on its own.
- **0093 (4295):** the timers run between deploys.
- **Undo:** each switch back to false. 0113/0116/0131 are one revert each. 0120 is one revert.

**§129 — 12 October 10:16 UTC, Misho in the code session's chat: „E კი, 6b კი, 6c კი, 6d კი"** (board 4126, the texts in
docs/scope/4126_RESEARCH_METHOD.md „Texts for Misho's yes", put to him at ~09:40Z). Earlier the same day: „დაიწყე რა
ადამიანების კვლევის მეთოდიც" (start 4126).
- **E — the extractor's brief** (`REGISTRATION_EXTRACT_BRIEF`), approved as written; the registration run (0193) is switched on with
  it. The spending stays inside §122's stop (60 searches, 30 pages a person).
- **6b** („possible" with source and date), **6c** (ask the owner when work status is unclear), **6d** („სამსახურში რამე სიახლეა?",
  at most once a month): approved as written.
- **6a** was not answered: it waits for item 3 (Tornike's Q1).
- **Later the same day, „6d კი"**: the sentence around the question (`WORK_NEWS_INSTRUCTION`), approved as written; 6d is switched on.
- **Undo:** each switch or text back out, one revert each.

**§130 — 12 October 11:00 UTC, Misho in the code session's chat: „კი, წაშალე"** (asked at 10:58Z: the one Axel research fact that
names member 13 at „GD Holding distribution group", the wrong company match v4 removed; AXEL INTELLIGENCE 6, box 54320).
- **The row:** `contact_facts.id = 17482` (affiliation, `source = 'public_research'`, `submitted_by_user_id = '0'`, loaded 10 Oct 07:08Z),
  on another member's number, not member 13's. Read-only check: it is the only row of the 2,611 that names GD Holding; no row names
  G.D. Alco as anybody's employer.
- **Statement (run by the operations session, on Misho's word in its chat):**
  `DELETE FROM contact_facts WHERE id = 17482 AND source = 'public_research' AND submitted_by_user_id = '0' AND value ILIKE '%GD Holding%';`
  One row expected; any other count means stop.
- **Undo:** none needed for a wrong fact. Package v5 must not carry it again.

**§131 — 12 October 11:06 UTC, Misho in the code session's chat: „ჩემგან ყველაფერზე კი გაქვს და გადაიტანე და გავტესტავთ"**
(yes to everything waiting on him; ship it and we will test). Covered, each as already put to him in this chat:
- the deploy of the chain 0170 → 0200, each alone, in order;
- the registration research run's spending (0196, §122's stop) and the GD Holding delete (§130);
- 0149 (chorus), asked again at ~06:50Z with the point that with the gate off campaigns open on targets the founder never approved;
- 3070's day-one sentences (the exact text shown at ~08:10Z): switched on as its own patch;
- the texts shown word for word at ~08:40Z for 2642 (refund rules in Netai's information), 2940 and 4491: each built and shipped on its own.
Not covered, because its exact text was never shown to him: 2114's greeting in kind (40d52b9, OFF).

**§132 — 12 October 11:39 UTC, Misho in the code session's chat: „1 კი, 2 კი, 3 კი, 4 A"**
Answers to the four questions put to him at ~11:35Z, each with its exact text shown:
1. 2114: a time-of-day greeting answered with the person's own words („დილა მშვიდობისა, მიშო! რით დაგეხმარო?") — yes; switched on.
2. 4657: LIKELY_EMPLOYER_NOTE, word for word as in `src/services/tools/likelyEmployer.ts` — yes; switched on.
3. 4657: the two covering indexes on "UserTags" and "UserAlias" (`ops/pending-migrations/4657_label_covering_indexes.sql`, CONCURRENTLY, ~1.2 GB, nothing deleted) — yes to preparing and running them. Ops runs it; ops' own rule asks his word in its chat too.
4. 2909: A — the plan sentence stays as it is; D561 (no „solved when" in the plan the owner reads) stands.

**§133 — 12 October 14:03 UTC, Misho in the code session's chat: „ყველაზე კი, გააკეთე"**
Yes to the three items waiting on him, each shown in his chat first:
1. 2642: the sentence for Netai's pricing information, word for word as shown at 11:59 UTC — „When asked about refunds or payments, always name the seller (Ally, Inc.) and the payment provider (Stripe), as on netai.guru/refund." Applied with prompt.sh (`ops/prompt-changes/2642b-seller-and-stripe-named`).
2. D647: rule 8 of the question editor's brief, word for word as shown at 12:25 UTC — „8. It never copies the owner's sentences word for word: it says what they need in its own words, in at most two short sentences, keeping every fact the reader needs to answer."
3. 4126 items 3 and 4, built as the founder's own D757 says (asked at ~12:35 UTC): people from public member lists in their own table (name, organisation, listed role, source, check date; never a „knows" link); contacts' research professional only (family and close skipped); no 30-day re-research for people who are Netai users. 6a's text still needs its own yes.

**§134 — 12 October 15:16 UTC, Misho in the code session's chat: „4720 A, გააკეთე"**
4720 (box 54881): a public profile found by a search was handed over as a link. Option A, as put to him at ~15:15 UTC: when a
web search's top three results hold a public LinkedIn profile, the server reads that one page itself (one paid Tavily extract,
recorded in the cost ledger) and hands it over in the same result with its URL and the day it was read. No model-facing text.

**§135 — 12 October 20:29 UTC, Misho in the code session's chat: „ყველაზე კი, გააკეთე"**
Yes to the fact-sheet texts shown at 19:04 UTC, word for word (board 2806, 2807, 2808): pricing (20 days with an invitation, 5
without; pack sizes; Stripe for packs; a failed payment retried 4 times, then cancelled), earnings (6 steps; 14-day hold), and the
consent and contacts lines of capabilities, limits and intro_flow. Applied with prompt.sh (`ops/prompt-changes/2806-*`, `2807-*`,
`2808-*`). The same answer covers the connector update (1256), offered as the next build.

**§136 — 12 October 20:50 UTC, Misho in the code session's chat: „კი, ჩართე და ops-ს გადაეცი"**
Yes to the connector tool `answer_member_question` (board 1256), its description exactly as shown at ~20:45 UTC (title „Answer a
question another member asked the user"; `TOOL_TEXTS.answer_member_question` in src/services/mcp/texts.ts). Switched on
(ANSWER_MEMBER_QUESTION_ON) and handed to ops as a patch.

**§137 — 12 October 21:13 UTC, Misho in the code session's chat: „ადმინკის ტოკენს მინდა რომ ვადა გავუზარდო დროებით 100 საათზე და გთხოვ ახლავე გააკეთე"**
The admin session (ADMIN_TOKEN_TTL in src/services/auth.service.ts) raised from 12h to 100h, temporarily, on his direct word.
Cost, as written beside the constant: no refresh and no revocation list, so a stolen admin token is usable for 100 hours.
Tokens issued before the deploy keep their 12h; it goes back to 12h when he says so.

**§138 — 13 October ~07:20 UTC, Misho in the code session's chat: „4657 კი, დაამატე"**
To the question put at 07:14Z: carry 4657's likely_employer field and its already-approved note (LIKELY_EMPLOYER_NOTE, §132.2, unchanged
word for word) on search_contact_by_name's result too, not only on get_contact_full_profile. The tester's 56332 runs used the name search
alone and one English answer said the label's company word as certain. Model-facing (D44): what the model is given changes, the text does not.
Undo: LIKELY_EMPLOYER_ON=false switches both places off; or drop the one withLikelyEmployers call in chat.service.

**§140 — 13 October 19:05 UTC, Misho in the code session's chat: „ჩემგან ყვეკაფერზე კია" (yes from me on everything)**
To the four texts that had been waiting on him, each put to him word for word in this chat today (D44):
1. 3070 (b): on the approve tap, while day one is still coming, the server writes the approval line itself, with no model run.
   ka „დამტკიცდა. ვიწყებ ახლავე." · en „Approved. I'm starting now." · ru „Принято. Начинаю." · es „Aprobado. Empiezo ahora."
2. 2311: when the server's introduction is refused because the go-between never opened the app, the owner is told:
   ka „{X} Netai-ზე რეგისტრირებულია, მაგრამ აპი ჯერ არ გაუხსნია, ამიტომ თხოვნას ვერ ნახავს, სანამ არ შემოვა. მაინც გავუგზავნო?"
   en „{X} is on Netai but hasn't opened the app yet, so they won't see the request until they do. Send it anyway?"
   ru „{X} есть в Netai, но ещё ни разу не открывал приложение, поэтому не увидит просьбу, пока не зайдёт. Всё равно отправить?"
   es „{X} está en Netai pero aún no ha abierto la app, así que no verá la petición hasta que entre. ¿La envío de todos modos?"
3. 4720/0254 (model-facing, fetch_page): „A company's own regulatory filing (a stock-exchange announcement such as an RNS) or its
   annual report counts as the institution's own page, even when hosted elsewhere."
4. 4919 (model-facing): the short-title instruction in src/services/shortTitles.ts (shortTitlesPrompt), switched on (SHORT_TITLES_ON).
NOT read as covered: back-filling short titles for existing conversations. That spends model calls, it was put to him as a separate
question, and „everything" here answered the texts on the table; it is asked again rather than assumed.

**§142 — 17 October ~20:50 UTC, Misho in the code session's chat: „5420 კი, ლიკას შეუვსე"** (board 5420; the open question in the row since 06:30Z: top Lika's one reward up from 0.16 to 1.00 by hand).

- **What it writes.** One `referral_transactions` row for Lika's account: `reason = 'earn'`, the same level as her reward, `source_user_id` = the invitee who paid on 6 Oct, `amount_usd` = the difference to 1.00 (0.84), and `external_id = 'topup_5420_<invitee id>'`. It is held like any reward (D677, 14 days), and the wallet shows it as a reward.
- **Route.** `POST /admin/referral-rewards/top-up` (admin token). Body: `{ "user_id", "source_user_id", "to_usd": 1, "board_row": "5420" }`. It writes only for a pair that already has a kept reward, and only the difference. A second call writes nothing (`already_met`), and the target is capped at 5.00.
- **Not covered:** a refund of the invitee's 6 Oct payment takes back the 0.16 (it is keyed to the payment), but not this row. The refund window for that payment ends on 20 Oct.
- **Undo.** `DELETE FROM referral_transactions WHERE external_id = 'topup_5420_<invitee id>';` This is one row and touches no other.

**§143 — 18 October ~09:50 UTC, #5611 (founder D808 / D812), Misho in the code session's chat: „1. კი"** (writing the two link limits and switching on the inviter-side rule).

- Two invitation links take at most 150 joins each, counted from the moment the limit is written, and none after 23 Oct 2026 23:59 Tbilisi (19:59Z). Inviters 501 (Tornike, Axel chat) and 564 (Iro, CELA chat).
  - `POST /admin/invite-link-limits {"inviter_user_id": 501, "max_joins": 150, "ends_at": "2026-10-23T19:59:00Z", "board_row": "5611"}`, and the same for 564.
  - Read back: `GET /admin/invite-link-limits`.
  - Undo: `DELETE FROM invite_link_limits WHERE inviter_user_id IN (501, 564)`. A link with no row has no limit.
- The inviter-side rule: a join through a member's link needs the inviter to have the new number saved.
  - `INSERT INTO app_flags (flag, enabled) VALUES ('invite_mutual_contacts', true) ON CONFLICT (flag) DO UPDATE SET enabled = true`.
  - Undo: the same with `false`.

**§144 — 18 October ~10:55 UTC, #390 (founder D814), Misho in the code session's chat: „კველაფერზე კი"** (10 USD of available referral balance on the founder's account 501, for his own spend test).

- `POST /admin/referral-rewards/credit {"user_id": 501, "amount_usd": 10, "board_row": "390"}` writes one `admin_credit` row (external id `credit_390`). It is not held: only `earn` rows are. A second call writes nothing.
  - Read back: `GET /billing/referral` on 501 shows the 10 USD as available, or `SELECT amount_usd, reason FROM referral_transactions WHERE user_id = '501' AND external_id = 'credit_390'`.
  - Undo, only before any of it is spent: `DELETE FROM referral_transactions WHERE user_id = '501' AND external_id = 'credit_390'`.

## 58 · WAR ROOM: A CARD'S MESSAGE SENT TO A REAL PERSON (#7591, founder 24 Oct)

- **What:** `POST /admin/war-room/cards/:id/send { text? }` sends the card's text to that person as Netai's own message (the #7360 path: the „Netai" conversation and a push).
- **Who authorises:** the founder, per card, on the final text (D881). Nothing is sent by the server on its own: cards are only found and briefed; the send is this call.
- **Guards:** one card is sent once (a second approval gets 409); no text and no draft → 400; a failed send frees the card for another try; the log line names admin, card and message id, never the words.
- **Undo:** a sent message cannot be unsent; a correction is a new card or a new #7360 message.


## 59 · TOKEN FLOOR 2000 FOR EVERY REAL MEMBER ACTIVE SINCE 21 OCT (#7756 / #7627, 26 Oct ~19:10Z)

- **Who authorises:** the founder's ask on #7756 („top up Nuka, Khatuna and George now; every real member from 21 Oct gets at least 2000"), done directly under Misho's standing rule of 26 Oct (ROUTINES hourly rule 5).
- **Who:** not deleted, not a test seat, typed at least one message in Netai since 21 Oct, balance under 2000. 48 people at the time of the read; 53 such members in all. George (598) and Nuka (190054) are among them. Khatuna has no account that typed since 21 Oct, so nothing is written for her.
- **What:** per person `POST /admin/users/:id/tokens { "tokens": 2000 - balance, "note": "#7756 floor 2000 (founder) — 26 Oct" }`. Nobody is lowered; nobody ends above 2000 by this call.
- **Undo:** the same call negated per person, `{ "tokens": -<amount>, "note": "undo #7756 floor" }`; amounts are in `GET /admin/users/:id/tokens` history under that note.

## 60 · #7827: OPEN ASKS ON PEOPLE WHO NEVER CAME TO NETAI WITHDRAWN (26 Oct ~19:15Z)

- **Who authorises:** the founder's Pr1 row #7827, done directly under Misho's standing rule of 26 Oct (ROUTINES hourly rule 5).
- **What:** `POST /admin/asks/withdraw-non-members {"dry_run": false}` after a dry run (129 open asks on 80 people, 94 goals). Each ask goes `sent` → `cancelled`; nothing is said to anyone; each goal's next wake sees no open ask there.
- **Undo:** `UPDATE task_asks SET status = 'sent' WHERE status = 'cancelled' AND id = ANY('{18389,13795,13762,13995,14554,24886,6635,6602,6701,14660,14853,27028,25147,8152,11094,1915,2050,2246,13169,22870,6272,6304,20230,6471,6636,6667,5710,1850,1981,1983,2048,6702,2180,2181,2245,23433,2510,23828,18712,19572,19571,13401,13399,19570,21882,15588,13400,19577,17524,21717,19042,26741,6370,19573,19576,19639,21420,21419,21418,21421,23434,8815,21617,21616,21618,9010,19277,19405,21718,7265,21716,9115,23860,23827,21880,22837,22939,23829,23795,23796,25715,23432,22941,22938,22904,22903,22940,22936,22937,25218,25213,25214,19275,24687,25217,25215,25216,14983,23596,23466,15643,19339,19638,26370,26368,26369,14663,14662,25280,14852,24688,24817,24819,24818,15086,27193,25712,25716,27820,25713,25717,25714,25718,25719,25842,26434,26436,26435,27787}'::int[])`.

## 61 · #7761: „chemi" REMOVED FROM GIORGI TURASHVILI IN THE FOUNDER'S PHONEBOOK (26 Oct ~19:45Z)

- **Who authorises:** the founder on #7761 („I have no 'chemi' on Turashvili"), done directly under Misho's standing rule of 26 Oct.
- **What:** `POST /admin/users/501/labels/remove { "alias_ids": [7043270], "tag_ids": [30049312], "confirm": true }` — the two rows on Turashvili's number only. Two other „chemi" tags of 501, on other numbers, are left as they are.
- **Undo:** re-insert the alias „chemi" and the tag „chemi" for owner 501 on that number (the number is read from the „Giorgi Turashvili" alias of 501).

## 62 · #6997: THE PERSON STORE LOADED LIVE (Axel v6 people, CELA people, stated ties, facts; 26 Oct ~19:35Z)

- **Who authorises:** row #6997, done directly under Misho's standing rule of 26 Oct.
- **What:** `POST /admin/base-people/load` per part, `dry_run:false`, after a dry run of each: people.csv (1,122), cela_people.csv (427), stated_ties.csv (5,386 ties; 970 people matched to a number via v7 person_numbers), facts.csv (2,265). Upserts by row key; no phone numbers in any file (tokens only).
- **Undo:** the store's tables are new since c993b3ed and held nothing before this load: empty them (`TRUNCATE` the base-people tables) to return to the state before.

## 63 · #7426: EVERY REAL MEMBER WHO TYPED AND WAS NEVER RESEARCHED IS QUEUED (Misho's yes, 26 Oct ~20:30Z)

- **Who authorises:** Misho, 26 Oct, his own chat: „4 კი" (research everyone, new and old).
- **What:** `POST /admin/registration-research/backfill {"dry_run": false}` after a dry run. Inserts one `registration_research` row (status queued) per real, undeleted member who has typed in Netai and has none; at most 500. The research ticker works the queue as for any new member (paid web search + model reading).
- **Undo:** `DELETE FROM registration_research WHERE status = 'queued' AND created_at > '<run time>'` stops the ones not yet run; facts already written stay, as for any research.

## 64 · #7726/#7727: STORED RESEARCH RE-CHECKED AGAINST WHAT MEMBERS SAVED (26 Oct ~21:00Z)

- **Who authorises:** rows #7726/#7727, done directly under Misho's standing rule of 26 Oct.
- **What:** `POST /admin/research-facts/recheck {"dry_run": false, "user_ids": [191076, 191045, 190746, 190713]}` after a dry run — only the accounts the rows name (two all-member dry runs held 736 and 780 facts: a true fact need not repeat the label word). For each person with public-research facts whose labels carry an identity word written by at least two different members (UGT, TBC, Axel…; a first dry run counting every label word held 736 facts and was narrowed), a research fact holding none of them goes `confirmed` → `possible`, with a conflict_note. Only `source = 'public_research'`; nothing deleted.
- **Undo:** `UPDATE contact_facts SET research_status = 'confirmed', conflict_note = NULLIF(REPLACE(conflict_note, 'held as possible on re-check (#7727): holds none of the words members saved', ''), '') WHERE source = 'public_research' AND conflict_note LIKE '%#7727%'`.

## 65 · TOKEN FLOOR 2000 FOR EVERY ACCOUNT ON NETAI (founder's ruling, box 76470/76476; 26 Oct ~21:10Z)

- **Who authorises:** the founder's ruling relayed by the tester („every account already on Netai is topped up now"), done under Misho's standing rule of 26 Oct; the same floor as §59, widened from „typed since 21 Oct" to every account on Netai.
- **Who:** not deleted, not a test seat, and on Netai (a thread, a search, or a live subscription): 128 accounts, 61 under 2000 at the read (619 among them).
- **What:** per account `POST /admin/users/:id/tokens { "tokens": 2000 - balance, "note": "founder ruling: every account on Netai at 2000 — 26 Oct" }`. Nobody lowered, nobody above 2000 by this.
- **Undo:** the same call negated per account; amounts are in each account's token history under that note.

## 66 · #7761: GIORGI TURASHVILI'S RESTORED ACCOUNT GETS ITS NUMBER BACK (26 Oct ~22:30Z)

- **Who authorises:** row #7761 („tell us whether these are one person — merge"), done under Misho's standing rule of 26 Oct; it completes the restore of 118509 (Misho's yes, 26 Oct).
- **Why:** the deletion outside Netai (20 Oct 14:25Z) rewrote 118509's number as „<number>_DELETED_<n>"; sign-in matches digits only, so his number opened 190086, an empty account the old Ally app created four minutes later (485 contacts, no thread, never typed).
- **What:** `POST /admin/users/118509/restore-phone {"dry_run": false}` after a dry run, in one transaction: 190086's number → „<number>_MERGED_118509", 190086 soft-deleted; 118509's number → the bare number. 190286 (a different number, 3 contacts, used today) is left as it is.
- **Undo:** 118509's number back to „<number>_DELETED_<n>" (the suffix is in this run's log line), 190086's number back to the bare number and its deletedAt cleared.

## 67 · #7525 PART 1: THE COMPANY BASE LOADED LIVE (founder's word 25 Oct „load it now"; 26 Oct ~23:10Z)

- **Who authorises:** the founder's word on #7525 (25 Oct 20:04 Tbilisi), done under Misho's standing rule of 26 Oct (the load had waited on his word).
- **What:** `POST /admin/company-base/load` per part, in order, chunked (≤1.5M characters, header repeated, split by CSV records), after a dry run: industries (46), companies (9,808), names (33,184), public people (≈9,836 kept), links (7,426, numbers via v7 person_numbers). Upserts by key; no phone numbers in any file.
- **Undo:** the company tables (migration 259) held nothing before this load: empty them (`TRUNCATE` companies, company_names, company_public_people, company_person_links, company_industries) to return to before.
- **Run (26 Oct ~23:30Z):** industries 46, companies 9,808, names 33,184, public people 9,767 (re-run with duplicate keys merged; the first run's 500 came from one chunk repeating a key). **Links: 0 written.** Every package number hash fails to match: the live server hashes all 109 roster numbers differently from the package (0 of 109; the Axel facts dry run finds 0 of 170, where 21 Oct wrote 7,152 facts on 607 numbers). The hash key moved with a server secret after 21 Oct. `532a8cdd` reads packages under MCP_REF_SECRET, JWT_SECRET and EXPORT_HASH_PREVIOUS_SECRET; neither current secret matches, so links wait on the retired secret being set as EXPORT_HASH_PREVIOUS_SECRET in Railway, or on a package re-hashed from a fresh export.

## 68 · #7726: THE WEB SECTION TAKEN OUT OF THREE WELCOME STUDIES (tester 76702; 27 Oct ~10:15Z)

- **Who authorises:** row #7726 (the tester's FAIL, 27 Oct 12:45 Tbilisi), done directly under Misho's standing rule of 26 Oct.
- **What:** `POST /admin/welcome-study/strip-web {"dry_run": false, "user_ids": [191045, 190746, 190713]}` after a dry run (3 notes). This deletes the section headed „საჯარო წყაროებში მოიძებნა:“ from each account's `welcome_study` note. Labels and the old-Ally standing stay. New studies keep a web result only when it holds a word members saved (b8703e5b).
- **Undo:** write each note back as it was. The route returns each note's `before` text, and the code session's scratchpad keeps that reply.

## 69 · #6997: AXEL PEOPLE IN THE PERSON STORE GET THEIR NUMBER FROM THE ROSTER BY NAME (27 Oct ~10:15Z)

- **Who authorises:** row #6997 (tester 76702 FAIL: Rustam's CELA 13 tie to George not read), done directly under Misho's standing rule of 26 Oct.
- **What:** `POST /admin/base-people/roster-phones {"dry_run": false, "roster_map_csv": <v6 roster_map.csv>}` after a dry run (102 AX- people; 86 match exactly one roster member by name; 7 fit two members and 8 fit none, and those 15 are left without a number). This sets `base_people.phone` only where it was empty. Before the run, no AX- person had a number.
- **Undo:** `UPDATE base_people SET phone = NULL WHERE person_key LIKE 'AX-%'` returns the store to its state before.

## 70 · #7690: WEB SEARCH ANSWERED BY GEMINI (Misho, his own chat, 27 Oct ~13:50Z: „GEMINI_API_KEY ჩავწერე შეგიძლია ჩართო")

- **Who authorises:** Misho, in this session's chat.
- **What:** `PUT /admin/flags/gemini_web_search {"enabled": true}`. With GEMINI_API_KEY in Railway, web_search and fetch_page go through Gemini with Google Search grounding; Tavily stays the fallback when a Gemini call fails.
- **Undo:** `PUT /admin/flags/gemini_web_search {"enabled": false}`. The switch is read with a 30 s cache, so Tavily answers again within half a minute, no deploy.

## 71 · WHATSAPP: NETAI'S TWO TEMPLATES SUBMITTED TO META (Misho, his own chat, 27 Oct ~13:50Z: „whatsapp თუ მზად არის გადაიტანე")

- **Who authorises:** Misho, in this session's chat.
- **What:** after 3ebe6ed0 (Lika's Utility wording) is live, `POST /admin/whatsapp/templates {"confirm": true}` submits `netai_notify` and `netai_welcome` to the WABA for Meta's review. Submitting costs nothing and sends nothing to anyone. The flag `whatsapp_channel` stays OFF: no template is approved yet, and the paid-send caps (1 per person per day, $50 a month) are not built.
- **Undo:** delete the two templates in Meta Business Manager → WhatsApp Manager → Message templates (a rejected or unwanted template can also simply stay unused).

## 72 · #8054 (2): THE „NOT SENT" LINE NO LONGER ASKS THE OWNER TO WRITE AGAIN (27 Oct ~16:00Z)

- **Who authorises:** board row #8054 (founder's case, 27 Oct 15:14 Tbilisi: „the guard … must NOT tell the user to repeat"), built directly under Misho's standing rule of 26 Oct. It replaces the §95 text Misho approved on 7 Oct.
- **What:** `NOT_SENT_LINE` (src/services/instructionUnsent.ts). Before: „კითხვა არ გაიგზავნა. გთხოვ, თხოვნა კიდევ ერთხელ მომწერე." Now: „კითხვა ვერ გაიგზავნა. ეს ჩვენი მხრის შეცდომაა, შენი თხოვნა სწორი იყო." The en / ru / es versions say the same. The line comes only after the run's second turn AND the server's own send (introduction, then the named contact) have both failed.
- **Undo:** revert the commit. No data is written.

## 73 · #8054 (1): NO APPROVE BUTTONS FOR WHAT THE OWNER JUST ORDERED (27 Oct ~16:15Z)

- **Who authorises:** board row #8054 (founder's case, 27 Oct: „no second plan card, no approve buttons for the same action"), built directly under Misho's standing rule of 26 Oct.
- **What:** a model-facing tool note, never shown to anyone. When the owner's own line in this run is an instruction naming one of their contacts (D316), present_choices with approve labels is refused with `INSTRUCTION_IS_THE_APPROVAL`: „Not shown: the owner's own line is the instruction, and an instruction naming their contact is the approval itself (D316). Send it now (ask_contact or request_introduction) and say in one line who it went to; no plan card and no approve buttons for it."
- **Undo:** revert the commit. No data is written.

## 74 · #8086: THE DAY AFTER A DECLINE, ONE NEW CONVERSATION WITH THE HELPER (27 Oct ~16:40Z)

- **Who authorises:** board row #8086 (founder's rule W7, 25 Oct, „BUILD #7661 part 1"), built directly under Misho's standing rule of 26 Oct.
- **What:** a daily job at 10:00 UTC (14:00 Tbilisi). For each real member who declined an ask 24–48 h earlier, who was not opened such a conversation in the last 7 days, and who got no new conversation today: ONE new regular conversation „Netai". Its first line is written by the model with the shared prompt, from the server event `AFTER_DECLINE_EVENT_BODY` (src/services/afterDecline.service.ts, model-facing, never shown), and a push follows. The event names nothing from the asker's goal. At most 30 a day. Recorded as product_events `after_decline_opened`. `POST /admin/after-decline-runs {user_ids}` runs it on fictional test seats only.
- **Undo:** revert the commit (the job stops). The conversations opened stay in their owners' lists like any other chat; `SELECT props->>'thread_id' FROM product_events WHERE event = 'after_decline_opened'` lists them.

## 75 · #7729 / #7828 / #7757: THE JOINER'S ONE FIRST MESSAGE (Misho's „კი", his chat, 27 Oct ~11:50Z; built 27 Oct ~17:40Z)

- **Who authorises:** Misho, „კი" in his own chat, 27 Oct ~11:50Z (it reverses his 26 Oct NO), and his „now" at ~15:58Z.
- **What:** every 10 minutes, each person who registered through Netai 15–120 minutes earlier (`"hasAccessToAlly" = true`, not a test seat), and who never had one, gets ONE first message in their main chat (`getOrCreateDefaultThread`), written by the model with the shared prompt from the server event `joinerEventBody` (src/services/joinerFirstMessage.service.ts, model-facing, never shown). If another member's open goal names one of the joiner's own work fields (the matcher's sure-match rule), the event carries ONLY that field. It carries never the goal's words, its owner or anyone named in it. Then the invite ask. A push opens that chat. Recorded as product_events `joiner_first_message` before the run, so there is never a second one. The wording is the prompt chat's.
- **Undo:** revert the commit (the job stops). Messages already written stay in their chats; `SELECT user_id, props FROM product_events WHERE event = 'joiner_first_message'` lists them.

## 76 · #8185: THE FOUNDER'S INVITED OLD-ALLY ACCOUNT 93863 LET IN (27 Oct ~18:45Z)

- **Who authorises:** board row #8185 („1) Link inviter 501 to 93863 and give him the launch tokens now"), built directly under Misho's standing rule of 26 Oct; the founder's case (box 77057/77059).
- **What:** (a) `POST /admin/guest-list {"group": "founder-invites", "days": 20, "inviter_user_id": 501, "phones": [<93863's own number, read from UserPhone, never printed>]}`. On his next „continue free" tap the door (startGuestDays) records 501 as inviter and starts the same 20 invitation days as any invited person. (b) `POST /admin/users/93863/tokens {"tokens": 2000, "note": "founder ruling: launch floor 2000 — #8185, 27 Oct"}` (his wallet read 0).
- **Undo:** (a) delete his guest_list row (`DELETE FROM guest_list WHERE "group" = 'founder-invites' AND user_id = 93863` once used, or by phone before), set `"inviterReferralUserId" = NULL` and end the trial (`POST /admin/users/93863/subscription {"action":"deactivate"}`); (b) `POST /admin/users/93863/tokens {"tokens": -2000, "note": "undo #8185"}`.

## 77 · #7822: THE RESULT BRIEF — KIND, SHAPE, CHECKPOINTS (Misho, his chat, 27 Oct ~18:50Z: „ეს სია … სულ დაასრულე")

- **Who authorises:** Misho in this session's chat (finish the list, which includes #7822), on top of the 26 Oct standing rule.
- **What:** migration 278 adds `tasks.result_kind`, `result_shape`, `checkpoints`. Model-facing text, never shown to anyone: three new optional fields on the `set_task_brief` tool (`result_kind` A–H with the kinds named, `result_shape`, `checkpoints` [{step, done}]), and a section in the goal's context: „შედეგის გეგმა (#7822): შედეგის სახე … / მზა შედეგი ასე გამოიყურება … / საკონტროლო ნაბიჯები … / ახლა იმუშავე შემდეგ ნაბიჯზე …". The chain of checkpoints per kind is the prompt chat's (the model writes it); the server keeps it and points every run at the next one.
- **Undo:** revert the commit. The three columns stay, unread (or `ALTER TABLE tasks DROP COLUMN result_kind, DROP COLUMN result_shape, DROP COLUMN checkpoints`).

## 78 · #7760: „NOT YET, I'LL KEEP IT IN MIND" — A ONE-TAP ANSWER TO AN ASK (Misho, his chat, 27 Oct ~18:50Z: „სულ დაასრულე")

- **Who authorises:** Misho in this session's chat (finish the list, which includes #7760).
- **What:** new server text real people read. A fourth button under „help" and „do you know" asks, before „later": „ჯერ არავის ვიცნობ, დავიმახსოვრებ" (en/ru/es the same). The asker is told „<name> ჯერ ასეთ ადამიანს არ იცნობს, მაგრამ დაიმახსოვრა.". The ask closes like a no (declined_at, the declined-recently guard). The helper's own assistant gets a `need` note: „დავიმახსოვრე, ერთ-ერთ წევრს სჭირდება: <the question without the asker's name>". The board's earlier note said the button text was the prompt chat's (D712). Misho's word now covers it, and the prompt chat may reword it.
- **Undo:** revert the commit. Notes already saved stay in the helpers' notes. Each one can be removed with forget_user_note, or listed with `SELECT id, user_id FROM user_notes WHERE text LIKE 'დავიმახსოვრე, ერთ-ერთ წევრს სჭირდება:%'`.

## 79 · M7 (#7757 / #7828): ONE LINE TO A MEMBER WHO NEVER UPLOADED CONTACTS (Misho, his chat, 27 Oct ~20:25Z: „შენი შეთავაზება გააკეთე")

- **Who authorises:** Misho in this session's chat, approving the proposal: an app card for notifications and install, a server chat line only for contacts.
- **What:** new server text real people read, and a write to live data. An hourly job (never in Tbilisi quiet hours) picks Netai members registered 3 hours to 14 days ago, not test seats, with no import that brought a contact and no "UserAlias" rows, who were never told. Each gets ONE line in their main chat, with a push: „შენი კონტაქტები ჯერ არ ატვირთულა. სანამ არ ატვირთავ, შენს წრეში ვერავის მოვძებნი და ვერავის ვკითხავ. ატვირთე და მაშინვე დავიწყებ." (en/ru/es the same), recorded in product_events as `contacts_missing_line` before it is written. At most 50 a run. `POST /admin/contacts-missing-lines {user_ids}` runs it now on up to 10 test seats only.
- **Undo:** revert the commit. Lines already written stay. They are listed with `SELECT user_id, props->>'thread_id' FROM product_events WHERE event = 'contacts_missing_line'`, and each can be deleted from conversations by its thread and text.

## 80 · #7822: A DEFAULT RESULT BRIEF WHEN THE MODEL WRITES NONE (tester 77135, prompt v13 round 3, 28 Oct ~00:30Z)

- **Who authorises:** board row #7822 (Misho's „სულ დაასრულე", 27 Oct) and the tester's ask in 77135. Built under the 26 Oct standing rule.
- **What:** at create_task the server writes a default into `tasks.result_kind`, `result_shape` and `checkpoints`. For a reach goal: kind C, „მფლობელი და ის, ვისაც ეძებს, ერთმანეთს დაუკავშირდნენ ნაცნობის გაცნობით.", plus three steps to the introduction. For a solve goal: no kind, a shape about one or two trusted people by recommendation, and three steps. This is model-facing text, never shown to anyone. The model's own set_task_brief replaces each field it gives.
- **Undo:** revert the commit. Defaults already written stay until the model overwrites them. List them with `SELECT id FROM tasks WHERE result_shape LIKE 'მფლობელს ჰყავს ერთი ან ორი სანდო%' OR result_shape LIKE 'მფლობელი და ის, ვისაც ეძებს%'`, and clear them with `UPDATE tasks SET result_kind = NULL, result_shape = NULL, checkpoints = NULL` on those ids.

## 81 · #8054: NO BUTTONS ANYWHERE, THE PLAN CARD'S TWO INCLUDED (founder 27 Oct 15:34 Tbilisi, decision B, box 76726)

- **Who authorises:** the founder's decision B, relayed by the tester on 27 Oct („NO BUTTONS anywhere … Misho's side: please also remove the app-drawn plan-card buttons „ვადასტურებ / შევცვალოთ" (typed „კი" already approves)"), and ops' 77138.
- **What:** what real people see changes. No button leaves the server any more, in history, in live events or in the chat response. The plan card's „ვადასტურებ / შევცვალოთ" go too. The model-facing plan notes and tool texts no longer tell the model to call present_choices after a plan. They tell it the owner answers in words, and that approve_task_plan runs only on a clear typed yes. Buttons already stored stay in the database, unshown.
- **Undo:** revert the commit. Stored buttons show again as before (only the plan card's two, per D846).

## 82 · #8252: THE MORNING NUDGE SAYS ONLY WHAT IS TRUE, AND STAYS IN ITS CHAT (a real member, 28 Oct 09:30 Tbilisi)

- **Who authorises:** board row #8252 (tester 77388, Pr1, a real user's push), built directly under Misho's 26 Oct standing rule.
- **What:** model-facing rules for the daily nudge, written in aiNotification.service. Write only what the context really says and invent nothing. When nothing concrete and true exists, answer {"skip": true} and no nudge goes. Address the member with „შენ", never „თქვენ", and never by name or nickname. The old line „if content is thin, still write personal, intriguing text" is gone. Live data: each nudge that goes is now also written as a server line into the chat its push opens (title, then body), so a tap finds it.
- **Undo:** revert the commit. Nudge lines already written stay in those chats. They can be listed by joining ai_notification_log to conversations on user_id, the text and created_at within a minute.

## 83 · A FICTIONAL SEAT'S ASK TO A REAL MEMBER, CANCELLED (tester 77396, 28 Oct 08:48Z; Misho, his chat, 28 Oct ~08:55Z: „შენი დავალებები ყველაფერი გააკეთე")

- **Who authorises:** Misho's word in this session's chat, given while this row was open. Also the tester's own ask in 77396 („with Misho's word"), and the founder's rule of 23 Oct: fictional seats never reach real accounts.
- **What:** live write on a real member. POST /admin/asks/30298/cancel. The ask was sent by fictional seat 195548 (goal 33700, an old 27 Oct plan approved by mistake) to real account 3222, in ask thread 71759, about a shrimp supplier. The member gets the usual „no longer needed" note, the conversation closes for them, and no reminder follows.
- **Undo:** none that is honest. A cancelled ask is not re-sent, and re-sending a test ask to a real person is the fault itself. The row stays in task_asks with status cancelled.

## 84 · #8285: THE DESK MAY SEARCH ONE USER'S OWN CONTACTS, NUMBERS TAKEN OUT (founder 28 Oct 15:58 Tbilisi; Misho, his chat, 28 Oct ~16:10Z: „1. კი")

- **Who authorises:** Misho's own word in this session's chat, answering „#8285 — may the admin search a user's own phone contacts?". Opening admin access to private phonebooks needs his word, and this is it.
- **What:** a new read-only admin route. `GET /admin/users/:id/contacts?q=<name|tag|company>`, or `?companies=A,B,C` (up to 20). It runs that user's own name and tag searches as that user, so it applies their exclusions and their labels. It returns names as saved, tags, employer/position, membership and closeness, with every number removed at any depth. Each call logs the admin id, the user id and the number of searches; the search words are not logged. It writes nothing and sends nothing.
- **Use:** only to help that same user (e.g. which of user X's contacts work at company Y).
- **Undo:** remove the route (one commit). No data changes.

## 85 · #6304: SERVER NOTES SAVED AS THE OWNER'S OWN WORDS BECOME EVENTS (tester 77502, 28 Oct 17:09Z)

- **Who authorises:** row #6304 (tester FAIL 2/5), done directly under Misho's standing rule of 26 Oct.
- **What:** migration 281, run once at startup. It covers 80 conversation rows (4 real people, 76 test seats) whose content is a server note: the far-find note or the foreign-word note. They were saved as role user, kind message, so each owner saw the note as if they had typed it. They get kind = 'event', like every other server note: the model still reads them, and the owner no longer sees them. Their ids are kept in server_notes_fixed_281 first.
- **Undo:** `UPDATE conversations SET kind = 'message' WHERE id IN (SELECT id FROM server_notes_fixed_281);`

## 86 · #8350: THE WEB'S ANSWER FIRST, SWITCHED ON; WEB-SOURCED NAMES KEPT (founder 29 Oct; Misho, his chat, 29 Oct ~08:30Z: „1 კი 2 კი 3 ახლა")

- **Who authorises:** Misho's own word in this session's chat, answering three numbered questions. 1: yes to the new model-facing texts (the question put to the web, the run's „already on the owner's screen" note, the 404 note). 2: yes to keeping a name a web search returned, with „(ინტერნეტის წყაროს მიხედვით, შეიძლება შეიცვალა)". 3: ship now, outside the 19:00Z window.
- **What:** b98ce31c and dfb7b7f4 to production (with 0f3edd90, #6304). Then the live switch: `PUT /admin/flags/world_answer_first {"enabled": true}`. From then on, a newly opened goal from a stated need makes one paid grounded web call (booked as web_search, logged as world_answer:opening). The answer is posted as an assistant message in that thread.
- **Undo:** `PUT /admin/flags/world_answer_first {"enabled": false}`. It takes effect within 30 s, with no deploy. Messages already posted stay in their threads. The name rule is undone by reverting dfb7b7f4.

## 87 · THE RUN WATCH: STUCK, APOLOGISING OR FAILED RUNS REACH THE CODE SESSION (Misho, his chat, 29 Oct ~13:25Z: „კი, დაიწყე")

- **Who authorises:** Misho's own word, answering „shall I build monitoring for runs that fail on our side?" after Giorgi's thread 74052.
- **What:**
  - Migration 283 creates `run_alerts`. Every 5 minutes the server writes one row per new finding:
    - a run whose send/consent tools were refused 3+ times across 2+ of them;
    - a reply apologising for a fault of ours;
    - a run that ended in the failure line.
  - It posts one line per pass in the box as claude_backend, listing ids and counts only: no names, no numbers, no message text.
  - The list is at `GET /admin/run-alerts`; `POST /admin/run-alerts/:id/handled` closes one.
- **Undo:** revert the commit. The cron stops with the next deploy. `DROP TABLE run_alerts;` removes the rows; nothing else reads them.

## 88 · #7525: THE REST OF THE COMPANY BASE (people in roles, person–company links) (Misho, his chat, 29 Oct: „4 კი", and the package uploaded in the chat ~14:10Z)

- **Who authorises:** Misho's own word („4 კი" to loading the rest of the company base) and the package he uploaded into this session (NETAI_COMPANY_BASE_FOR_MISHO_2026-10-29.zip).
- **What was written, 14:20Z:** `links` only, through `POST /admin/company-base/load`. 119 new person–company links, each placed by a unique roster name. person_company_links went from 2,402 to 2,521.
- **Not written:**
  - `public_people`: the file's 14,994 rows hold 11,571 unique ones. Of those, the 9,767 that carry a role are exactly the 9,767 already live. The rest have no role („saved with a company label") and are not loadable by design. Nothing was missing.
  - The first real attempt failed whole, on duplicate rows in one batch („ON CONFLICT … cannot affect row a second time"), and wrote nothing.
  - 7,311 links need the Axel package's person_numbers.csv to find their number. It is not in this package.
- **Undo:** the tables as they stood before, all rows (9,767 + 2,402), are kept in the session's scratchpad (undo88/). Undo for the links = delete the person_company_links rows not in that copy (the 119). Nothing else reads them but find_companies_for_need.

## 89 · CASE DESCRIPTIONS REWRITTEN UNDER RULE 3 (Misho, his chat, 29 Oct ~13:15Z: „ახლავე"; the GPT model at his word „საქმის აღწერაც gpt ს იგივე მოდელზე გადაიყვანე")

- **Who authorises:** Misho's own word, after Giorgi's screen showed „მიზანი: თქვენ გჭირდებათ…". Ops raised it in TO_CODE 14:30Z.
- **What:** live text on members' cases. 6437dfea raised CASE_DESCRIPTION_RULE to 3. Every case description written under an earlier rule is rewritten the next time its thread runs or is read without one: informal, no label, one or two natural sentences, by the chat's GPT model. Only threads.case_description, case_description_at and case_description_rule change. The owner's messages are untouched.
- **Kept first, 14:40Z:** all 3,340 descriptions as they stood (id, text, rule), in the session's scratchpad (undo89/case_descriptions.json). 4 had already been rewritten under rule 3 between 14:10Z and the copy; their earlier text was not kept.
- **Undo:** `UPDATE threads SET case_description = <kept text>, case_description_rule = <kept rule> WHERE id = <id>` for each kept row, plus reverting 6437dfea so they are not rewritten again.

## 90 · #8154: GIORGI'S ASK TO LIKA UN-DECLINED (G-208, 29 Oct 19:11 Tbilisi)

- **Who authorises:** board row #8154 (FAILED on Giorgi's own account, G-208, „back to build, urgent"), done directly under Misho's standing rule of 26 Oct and his word of 29 Oct to fix what a real person hits.
- **What:** live write on one real ask. Lika answered „ქართველი ფეხბურთელები არ ვიცი. შემიძლია კალათბურთელი შემოგთავაზო" and the typed-decline rule marked it declined. The fix (typedDecline.ts) stops that from now on. This clears the one mark it left: `UPDATE task_asks SET declined_at = NULL WHERE id = 31089 AND declined_at IS NOT NULL`. The ask stays answered with her words, and the route shows it as an answer, not „უარი თქვა".
- **Undo:** `UPDATE task_asks SET declined_at = '2026-10-29T15:11:30Z' WHERE id = 31089;`

## 91 · #7525: LINKS PLACED WITH THE AXEL v7 person_numbers.csv (Misho uploaded it in his chat, 29 Oct ~16:00Z)

- **Who authorises:** Misho's „4 კი" (the rest of the company base) and his upload of NETAI_AXEL_PERSON_NUMBERS_v7_FOR_MISHO_2026-10-29.zip into this session.
- **What:** `POST /admin/company-base/load` part links, with person_numbers.csv. Only roster / roster — likely / strong ties load; the 761 weak ones are skipped by the loader.
  - Dry run: 976 links written. Every one was placed by a unique roster name (the rule §69 used): the file's number tokens resolve to no live number, because they were made under a retired server key.
  - 4,939 rows have tokens that resolve to nothing, and 1,515 have no token at all; both stay out.
  - Upsert on (phone, company, evidence, role).
- **Kept first:** all 2,521 person_company_links rows as they stood, in the session's scratchpad (undo91/links.json).
- **Undo:** delete the person_company_links rows not in that copy, and restore the refreshed fields from it.

## 92 · #7525: THE NEW LIST — LINKS PLACED BY THE NAME MEMBERS SAVED THE PERSON UNDER (29 Oct ~19:30Z)

- **Who authorises:** Misho, 29 Oct: „ძველ გასაღებებს ვერ აღადგენთ. ახალი სია გააკეთე".
- **What:** after 3a239b85 is live, `POST /admin/company-base/load` part links again, chunked as in §91, with the Axel v7 person_numbers.csv.
  - The loader now finds a person's number by the full name members saved it under. It places a link only when one number alone carries that name, across the roster and every member's phonebook, and no two people in the file share the name.
  - People the package ties only weakly stay out.
  - A dry run comes first. Upsert on (phone, company, evidence, role).
- **Done 29 Oct ~20:15Z** (3a239b85 live as 9557105):
  - Dry run, then load: 1,305 links placed. 691 were by a roster member's name and 614 by a phonebook label. 431 rows were weakly tied and stayed out. 5,694 rows still have no number.
  - The table went from 3,368 to 3,972 rows, and confirmed links from 451 to 721.
- **Kept first:** all 3,368 person_company_links rows as they stood, in the session's scratchpad (undo92/links.json).
- **Undo:** delete the person_company_links rows not in that copy, and restore the refreshed fields from it.

## 93 · #6997: NUMBERS FOR PEOPLE IN THE STORE, BY THE NAME MEMBERS SAVED THEM UNDER (29 Oct ~19:30Z)

- **Who authorises:** Misho's „ახალი სია გააკეთე" (above), and row #6997 (the tester's FAIL: known_by empty for the Kazakhstan check people).
- **What:** after b174c7b6 is live, `POST /admin/base-people/phonebook-phones {"dry_run": false}`, after a dry run.
  - A person in base_people with no number gets the one number whose roster name or phonebook label carries their full name.
  - It sets `base_people.phone` only where it is empty.
  - Names carried by two numbers, or shared by two people, stay empty.
- **Done 29 Oct ~20:35Z** (b174c7b6 live as 16580f5):
  - Dry run, then load: 371 people got a number. 6 were found by a roster member's name and 365 by a phonebook label. 57 shared a name and stay empty.
  - The store now holds 2,579 people, 1,152 of them without a number. The Kazakhstan check's CELA 16 person now has 3 ties with a number (before: 0).
- **Kept first:** the person_key of every person without a number (1,523), in the session's scratchpad (undo93/without_phone.json).
- **Undo:** `UPDATE base_people SET phone = NULL WHERE person_key = ANY(<the keys in that copy>)`. Before the run, all of them were empty.

## 94 · #7758: THE AXEL ROSTER FOLLOWS AXEL'S OWN CURRENT/FORMER LIST (done 30 Oct 15:06Z, after 49f84e76 went live)

- **Who authorises:** Misho's yes on #7758 (29 Oct, „კი, შენი რჩევით გააკეთე"). The list is the tester's file from Axel's own member list of 4 Oct plus the founder's dated corrections (box 78806, 113 rows: 97 current, 16 former; the invited-not-joined are left out).
- **What:** `POST /admin/roster/Axel/membership-list {"csv": …, "dry_run": false}` after a dry run.
  - A current member gets `member_of = Axel`. A former one has that row soft-retracted and gets the „Axel (former member)" affiliation.
  - People are found by person-store key, or by a name one person alone carries.
- **Kept first:** the ids of every live `contact_facts` row with `field_type = 'member_of' AND value = 'Axel'`, and of every „(former member)" affiliation, in the session's scratchpad (undo94/).
- **Undo:**
  - Retract the rows the load created (ids not in the copy, created after the load).
  - Set `retracted_at = NULL` on the member_of rows in the copy that the load retracted.
- **Done, 30 Oct 15:06Z** (on Misho's „now", after a dry run with the same counts):
  - 113 rows: 97 current, 16 former. 23 were not found: 14 people in the store with no number, and 9 keys not in the store. Membership is held by number, so none of the 23 is a route either.
  - 6 changed. Live `member_of = Axel` went from 109 to 108 (2 former members retracted, 1 current added), and „Axel (former member)" went from 1 to 6.
  - The copy is in undo94/ (member_of.json, former.json, load_started_at.txt).
- **Re-run, 30 Oct ~19:50Z** (39aa042e live: a person the store lacks is found by the one number members saved that full name under). Same route, same file, same undo.
  - Dry run: 113 rows, 19 not found (was 23), 4 found by saved name.
  - The copy is in undo94b/ (108 live member_of, 6 former marks, load_started_at.txt).
  - Done: 4 changed, all four former members the store lacked. Live `member_of = Axel` stays 108; „Axel (former member)" went from 6 to 10. The undo is the same as above, against undo94b/.

## 95 · #7758: EMPLOYMENT HISTORY FROM THE FOUNDER'S WORD (tester's CSV, box 78937; done 30 Oct ~17:15Z)

- **Who authorises:** Misho's yes on #7758 (29 Oct, „კი, შენი რჩევით გააკეთე"), with his limits. Also his yes of 30 Oct ~10:00Z („ჩემთან კითხვები შენი რეკომენდაციით გააკეთე"): „founder, <date>" counts as a source (0c53ee12).
- **The file:** 28 rows, everyone the founder named as ex-ARCi; one of them is current.
  - There are no years yet, so no „former colleagues" ties come out of it. Ties need overlapping years, and those wait for research.
  - Two rows carry no key and load by a name one person alone carries.
  - The source field „founder, <date>" holds a comma, so it is quoted before the load. Nothing else in the file is changed.
- **What:** `POST /admin/base-people/employment {"csv": …, "dry_run": false}` after a dry run.
- **Kept first:** the person keys the dry run resolves, in the session's scratchpad (undo95/).
- **Undo:** `DELETE /admin/base-people/:key/employment` for each kept key. It removes that person's rows and rebuilds the ties.
- **Done, 30 Oct ~17:15Z** (after a dry run with the same counts): 28 rows, 9 written, 0 colleague ties (no years yet).
  - 19 were left out as person_not_in_store. 18 of the file's keys are not keys of the person store, and Misho's limit is „only people already in the store".
  - The 9 loaded keys are in undo95/loaded_keys.json, so the undo is the DELETE route for each of them.

## 96 · #7729/#7757: THE FIRST MESSAGE FOR THE WEEK'S MEMBERS WHO NEVER OPENED A CHAT (Misho, 30 Oct ~17:35Z, his chat: „შენი რჩევებით გააკეთე")

- **What Misho said yes to:** the code session's recommendation. Members who registered on Netai in the last 7 days and never opened a chat get the first message, once each. No old Ally accounts.
- **Who:** real Netai accounts (`hasAccessToAlly`) of the last 7 days that are not test seats, have never typed a line anywhere, and have no first message yet.
  - The hourly job has already written to every new joiner since 27 Oct, so at 17:40Z this is 1 person.
  - Anyone who already holds an unanswered first message gets nothing more (#7757: never a second message while one is unread).
- **What:** `POST /admin/joiner-first-messages/backfill {"dry_run": true}`, read the count, then `{"dry_run": false}`.
- **Undo:** a message cannot be unsent. What can be undone is its row: delete the assistant message of the run that the `joiner_first_message` event names (`props.thread_id`, written after the event), and the event itself.

## 97 · #8350: WEB SEARCH BACK ON TAVILY WHILE GEMINI TAKES ~19 s A SEARCH (30 Oct 21:21Z; undone 21:43Z)

- **Who authorises:** mine. The switch is the one I turned on under register §70 for #7690, on Misho's „შეგიძლია ჩართო" (27 Oct); the founder made #8350 P1 tonight (tester 79211: the first answer within 30 s, the official page read).
- **Why:** until about 20:00Z Gemini refused every call, so every web_search went to Tavily, which answers in about 3 s (hourly medians 2–4 s for two days). Once Gemini answered again, each web_search took about 19 s (37 calls, 20:00–21:00Z). A run's searching has a 25 s clock (chat.service SEARCH_TIME_BUDGET_MS), so one or two searches spent it and the page reads after them were refused: that is the tester's „fetch_page fails on moh.gov.ge / napr.gov.ge" (refused, not failed).
- **What:** `PUT /admin/flags/gemini_web_search {"enabled": false}`. web_search goes back to Tavily and fetch_page to Tavily's extractor. The first answer (world_answer) still uses Gemini and GPT, now both at once (#8350 commit tonight).
- **Undo:** `PUT /admin/flags/gemini_web_search {"enabled": true}`. Read with a 30 s cache, no deploy.
- **Back on when:** a Gemini search is measured at a few seconds again, and the open question on Google's terms for grounded results (§70) is answered.
- **Done 21:21Z, UNDONE 21:43Z** (the flag on again). The tester's 79209/79211, read after the switch, show that the Gemini searches found the official pages and the right names in 20 of 20 runs, where Tavily had found 0 pages on the same asks (78807). Speed is not worth that loss. No web_search ran while the flag was off. Item 2 is fixed in code instead: a run's first two reads of an official page are outside the search budget (officialPageRead.ts).

## 98 · A REAL MEMBER'S LIST READ AGAIN AND WORKED AGAIN (tester 79334, 31 Oct ~05:30Z)

- **Who authorises:** mine, under the work loop's rule: a fix a real person needs ships at once. A real member's „კი" at 02:50Z did not continue their 479-row list.
- **Why:** the file was uploaded on 30 Oct before 7a3a4059 (13:42Z), so the stored table took the LinkedIn note line as its header: one column, and every row called by a first name. Then all 479 names were looked up at once, and 478 stayed „unchecked" with nothing to check them again (fixed by the waves in this commit).
- **What, in order:**
  1. `POST /admin/thread-files/<file>/reparse {"dry_run": true}`, then read the before/after counts (columns 1 → about 7). If they look right, `{"dry_run": false}`.
  2. `POST /admin/list-goals/<goal>/rework {"file_id": <file>}`. This drops the goal's list rows that were only looked up (nobody was asked about any of them: 478 unchecked, 1 no route) and works the list again from the re-read file. Nothing is sent to anybody.
- **Kept first:** the stored file's columns, rows, rows_cut and text_content, and the goal's list_items rows, in the session's scratchpad (undo98/).
- **Undo:** write the kept columns/rows/rows_cut/text_content back to the file row, delete the goal's list_items, and insert the kept ones.
- **Done, 31 Oct:**
  - 05:02Z, the re-read: columns 1 → 7, rows 500 → 498.
  - 05:03Z, the first rework on 87c17a75: all 477 rows still unchecked. Waves of 20 were too many for that member's contacts, which led to 89b1564b.
  - 05:19Z, the rework on 89b1564b: 477 rows. Within two minutes, 344 have a way in through the owner's own contacts, 121 have none, and 12 stay unchecked (a wave ran out its time).
  - Nothing was sent to anybody. The kept copy is in undo98/ (thread_file.json, list_items.json).
  - **CORRECTION (tester 79366):** the 05:19Z „344 with a way in" were first-name matches, not ties. That was my fault, from the lookup's first-name-only check.
  - 07:05Z rework on a08d4946 (surname needed): 126 with a way in, 351 none; 8 still shared only the surname.
  - 07:50Z rework on 1fe0490c (in a list of people the first word is the first name): 477 rows, 118 with a way in (every one carries the row's first name and surname), 359 none, 0 unchecked. Nothing was sent to anybody.

## 99 · #8449: THE FIRST MESSAGE FOR EVERY MEMBER WHO NEVER OPENED NETAI (the founder's „yes", 31 Oct 15:34Z; Misho: „როგორც იტყვის ისე გააკეთე")

- **Who authorises:** the founder on board #8449 (via the tester, box 79560): „yes", no day limit, each once, never 03:00–08:30 Tbilisi. Misho, his chat, 31 Oct: the founder decides and we do as he says.
- **Who:** real Netai accounts (registered through Netai, not deleted, not test seats) that registered more than 7 days ago, never typed a line, and have no first message yet. A rough count at 15:45Z, before the test-seat and already-welcomed exclusions: about 1,030, registered 14 Jul – 24 Oct.
- **What:** `POST /admin/joiner-first-messages/backfill {"days": 3650, "dry_run": true}`, read the count, then `{"days": 3650, "dry_run": false}`. Each call takes at most 100, oldest first. Batches go only by day in Tbilisi, an hour or more apart; a run stops by itself when the night begins.
- **Undo:** a message cannot be unsent. Its row can be undone as in §96.
- **31 Oct 19:25Z:** 115343b7 is live. The dry run with days 3650 gives **37** candidates. The rough 1,030 had counted test seats and already-welcomed members. The send is planned for 1 Nov 10:00 Tbilisi (06:00Z), one batch.
- **31 Oct 22:13Z:** Misho, his chat: „ხვალ 10-ზე გაგზავნე და მერე მომწერე".
- **1 Nov 06:00Z — SENT.** The dry run gave 37, and the send was started at once. Read-only check at 06:15Z: 37 joiner_first_message events (06:00:43Z–06:11:34Z), 37 different members, each with its thread. There is exactly one visible Netai message in each of the 37 threads; the extra empty assistant row per thread is the same as on earlier joiners and is never shown. None went before 08:30 Tbilisi. Nothing is left: a second dry run would give 0.


## 100 · ONE LINE WHEN A MEMBER'S CONTACTS HAVE ARRIVED (Misho, his chat, 2 Nov; built under the 26 Oct standing rule)

- **Who authorises:** Misho's standing rule of 26 Oct (new server text real people read is built and shipped directly). The reason is a real joiner on 2 Nov whose upload loaded in the background with no word from Netai. Misho was told in his chat before it was built.
- **What:** new server text real people read, and a write to live data. When an upload through the contacts link has saved at least one contact, the member gets ONE line in their main chat: „კონტაქტები მივიღე. ახლა შენს წრეში შემიძლია ძებნა — მითხარი, ვინ ან რა გჭირდება." (en/ru/es the same). It is recorded first in product_events as `contacts_received_line`. A push goes with it only outside Tbilisi quiet hours; in quiet hours the line is written with no push. Chat-attached parts (the connector) do not trigger it.
- **Undo:** revert the commit. Lines already written stay. They are listed with `SELECT user_id, props->>'thread_id' FROM product_events WHERE event = 'contacts_received_line'`, and each can be deleted from conversations by its thread and text.

## 101 · WHATSAPP CHANNEL ON FOR MISHO'S TEST (Misho, his chat, 3 Nov ~17:05Z: „ჩართე არხი თუ შეგიძლია და გავტესტავ")

- **Write:** `PUT /admin/flags/whatsapp_channel {"enabled": true}`, which sets one row in `app_flags`.
- **Effect:** Netai's WhatsApp messages go only to people who switched them on in their profile. At this write that was one real account, which opted in on 27 Oct, plus whoever switches them on for the test. Only the approved templates (netai_welcome, netai_notify) are used outside the 24-hour window.
- **Before:** `enabled` false, and WHATSAPP_CHANNEL_ON not set.
- **UNDO:** `PUT /admin/flags/whatsapp_channel {"enabled": false}`. Sending stops within the flag's 30-second read cache. Nothing already sent can be recalled.

## 102 · REAL DELETES OF TEST SEATS BY THE TESTER (Misho, his chat, 4 Nov ~07:50Z: „ყვეკა შენი რეკომენდაციით გააკეთე", on the recommendation that the tester may really delete fictional-number seats)

- **Write:** `DELETE /admin/test-accounts/<seat>?dry_run=false`, called by the tester.
- **Scope:** the route refuses (403) anything that is not a test seat on a fictional number before anything runs. The erasure is one transaction (privacyRights.deleteMyAccount), the seat row is released, and its fictional number goes back to the pool.
- **UNDO:** none for the erased seat's own data. A new seat on the freed number is created with `POST /admin/test-accounts`. Nothing on a real account is touched.

## 103 · OLD PERSONAL ID NUMBERS MASKED IN OWNERS' STORED LINES (Misho, his chat, 4 Nov ~07:50Z: „ყვეკა შენი რეკომენდაციით გააკეთე", on the recommendation to clean rows stored before #8618)

- **Write:** migration 291_mask_old_personal_ids.sql, which runs once on deploy. In owner lines (role 'user') that hold a standalone 11-digit number, the number is replaced with „[პირადი ნომერი დამალულია]". 7 rows when written. content_json is kept in step where it is a plain string.
- **Before:** every changed row's content and content_json is copied into conversations_pid_backup.
- **UNDO:** `UPDATE conversations c SET content = b.content, content_json = b.content_json FROM conversations_pid_backup b WHERE b.conversation_id = c.id;` Then drop the backup table once the undo is no longer wanted. The backup itself holds the numbers, so it is dropped after 7 days unless Misho says otherwise.

## 104 · IDLE GOALS REMINDED AT 2 AND 5 DAYS, THEN QUIET (Misho, his chat, 4 Nov ~07:50Z: „ყვეკა შენი რეკომენდაციით გააკეთე", #8625)

- **Write:** migration 292 adds tasks.idle_reminders and tasks.idle_reminded_at. From then on, the wake ticker writes those two columns and moves next_wake_at for goals nobody has written in for 2 days or more. Of the 3,000 open goals with a wake when this was written, 1,509 had been idle 2 days and 492 had been idle 5 days.
- **Effect:** such a goal gets one ordinary reminder at 2 days and one question at 5 days (close it or change it?). After that its next wake moves 30 days on. An owner's message or a helper's answer starts the count again. Answer wakes are not touched.
- **UNDO:** `UPDATE tasks SET next_wake_at = NOW() + interval '1 day' WHERE status = 'open' AND idle_reminders >= 2;` brings every quieted goal back to a daily wake. To switch the rule off, revert the commit; the two columns are harmless left in place.

## 105 · RUN TRACE READER OPEN ON REAL CONVERSATIONS UNTIL 4 DEC (Misho, his chat, 4 Nov ~07:50Z: „ყვეკა შენი რეკომენდაციით გააკეთე", on the recommendation to set the date 30 days out)

- **Write:** Railway variable PILOT_CONVERSATION_READER_UNTIL = 2026-12-04, set with scripts/ops/env.sh at night after the batch. Setting it restarts the service.
- **Effect:** admins can open the run trace (/admin/threads/:id/trace) for real members' conversations until that date. The route refuses dates more than 45 days out.
- **UNDO:** `./scripts/ops/env.sh unset PILOT_CONVERSATION_READER_UNTIL`, then a push to main to restart, because unset does not restart by itself.

## 106 · WHATSAPP BUSINESS ACCOUNT SUBSCRIBED TO THE APP (Misho himself, in Meta's Graph API Explorer, 4 Nov ~10:50Z)

- **Write:** POST /{WhatsApp Business Account}/subscribed_apps for the „OTP" app. Before it, GET on the same path returned an empty list, so Meta delivered inbound messages to no app. The webhook itself was set and verified.
- **Effect:** inbound WhatsApp messages reach /webhooks/whatsapp. Misho's test message at 10:53Z came in and was answered.
- **UNDO:** DELETE on the same path in the Graph API Explorer, with the app's token. Inbound messages then stop arriving. Outbound templates are not affected.
- Written down after the fact: Misho made this write himself, in his own Meta account. No id is written here.

## 107 · WHATSAPP VOICE NOTES READ (Misho, his chat, 4 Nov ~11:20Z: „კი, გააკეთე შენი რეკომენდაციებით")

- **Write:** Railway variable WHATSAPP_VOICE_ON = true, set with scripts/ops/env.sh after the voice commit is live. Setting it restarts the service.
- **Effect:** a voice note sent to Netai in WhatsApp is fetched from Meta and transcribed by the recogniser the app already uses (OpenAI; SPEECH_TO_TEXT_ENABLED is already on). The member first gets „🎤 გავიგე: …", then the answer. Limits: 3 minutes per note, and the existing 20 minutes a day per person. Each note is charged in usage_events, kind 'speech'. When written, 6 members had WhatsApp switched on, so the first users are the team.
- **UNDO:** `printf false | ./scripts/ops/env.sh set WHATSAPP_VOICE_ON`. Voice notes are then answered „ხმოვან შეტყობინებებს ჯერ ვერ ვკითხულობ — დამიწერე".

## 108 · MIGRATION 300: EXISTING QUIET ASKS MARKED AS ALREADY TOLD (lead session, 5 Nov ~14:55Z; board #7760, under Misho's „ship everything now")
- **What:** migration 300 adds `task_asks.silence_told_at` and sets it to NOW() on every ask still `sent`, not expired and not yet told.
- **Why:** the new 3-day silence wake (#7760) would otherwise wake every goal with an ask already 3–14 days quiet at the first sweep, in one burst of messages to real owners about old asks. Only silences that begin after the deploy are told.
- **Rows:** asks only; no message is sent, nothing else changes.
- **UNDO:** `UPDATE task_asks SET silence_told_at = NULL WHERE silence_told_at = '<the deploy time>';` (then the backlog is told at the next sweep), or `ALTER TABLE task_asks DROP COLUMN silence_told_at;` together with reverting bba13a87.

## 109 · AUTONOMY STAGE 3: FIVE PROMPT BLOCKS REPLACED (Misho, his chat, 5 Nov ~17:00Z: „კი", on the 12-point summary of P1–P12)
- **What:** `PUT /admin/prompt-blocks/:name` with `content` only, for core_shared, task_main, task_rules, qa_main and request_main. Each new text is the paste-ready file in `docs/prompt_stage3/blocks/` (stage-3 session, CHANGES.md P1–P12). Modes, model, sort order and the enabled flag stay as they are.
- **When:** right after stage 2 (plan as steps, ship commit c9cc749b) is live, because the new text relies on steps and the „სად ვართ" block.
- **Checked before the write:** each live block equals the 5 Nov snapshot in `docs/prompt_live_5nov/` character for character (nobody changed them since). Sizes: task_step 35,436 → 37,075 of 48,000.
- **UNDO:** put back each block's content from `docs/prompt_live_5nov/<name>.md` with the same route (`PUT /admin/prompt-blocks/<name>` with `{"content": …}`); the store's own history (`GET /admin/prompt-blocks/<name>/history`) holds the earlier versions too.

## 110 · PROMPT CHECK A1, A2, A4: TWO PROMPT BLOCKS EDITED (Misho, his chat, 6 Nov: „კი, სამივე ჩასვი", on the exact old → new texts)
- **What:** `PUT /admin/prompt-blocks/:name` with `content` only, for core_shared and task_main. Three edits from Tornike's prompt check (5 Nov): A2 — „ვის დავუკავშირდე პირველად?" leaves the approved forms, and options are named only when the owner asked to choose; A1 — an introduction on a name given is automatic only under an approved plan whose step says on_named: introduce, otherwise one question naming who and through whom; A4 — steps run one at a time in the plan's order. Modes, model, sort order and the enabled flag stay as they are.
- **Checked before the write:** both live blocks were unchanged since the stage-3 write (updated 5 Nov 17:56Z) and each replaced sentence occurs exactly once. Sizes: core_shared 19,705 → 19,775, task_main 6,531 → 6,962 (task_step about 37,600 of 48,000).
- **UNDO:** put back each block's content from `docs/prompt_live_6nov/<name>.md` with the same route (`PUT /admin/prompt-blocks/<name>` with `{"content": …}`); the store's history holds it too.

## 111 · BATTERY C5: ONE LINE ADDED TO request_main (Misho, his chat, 6 Nov: „ახლავე ატვირთე და პრომპტის ხაზიც ჩასვი", on the exact text)
- **What:** `PUT /admin/prompt-blocks/request_main` with `content` only. After „… Open no goal of the owner's own for it." one sentence: „When the owner names who should carry it („ask X in my name“), that is the route: carry it to X even when you see a direct path — you may mention the direct path in one line, never instead of doing what he said." (the tester's battery C5: the owner's „ask Nana in my name" was overruled for a direct path).
- **Checked before the write:** the live block equals this morning's read (5 Nov 17:56Z version); the anchor sentence occurs once. Size 2,877 → 3,089.
- **UNDO:** put back the content from `docs/prompt_live_6nov/request_main.md` with the same route.

## 112 · LIKA'S TEST, 2: A4 SAYS „UNLESS THE OWNER ASKS FOR SEVERAL AT ONCE" (Misho, his chat, 6 Nov: „2 ზე ერთდოულად მიწერე და დანარჩენი შენ როგორც თვლის სწორად ისე გააკეთე")
- **What:** `PUT /admin/prompt-blocks/task_main` with `content` only. The A4 sentence (write 110) „… — never all at once." becomes „… — never all at once, unless the owner asks for several at once („მისწერე ორივეს“): then send them together, in this turn." — the prompt half of the server change that lets the owner's own turn ask several go-betweens at once.
- **Checked before the write:** the live block equals write 110's text; the sentence occurs once. Size 6,962 → 7,063.
- **UNDO:** put back the content from `docs/prompt_live_6nov/task_main_after110.md` with the same route.

## 113 · MISHO'S STUDENT SEARCH, OPTION B: ONE SENTENCE ADDED TO core_shared (Misho, his chat, 6 Nov: „მეორეზე ბ ვარიანტი", then „ახლავე ატვირთე და პრომპტის ხაზიც ჩასვი", on the exact text)
- **What:** `PUT /admin/prompt-blocks/core_shared` with `content` only. After „… — never a delay, a fault, „ვერ მოხერხდა“ or an apology." one passage: when a search ends without a warm way in, try one other way in the same run (the role that handles the need, or the owner's network for people who know such a person), give both results, and close with one question — is this enough, or try another direction; searching needs no yes, writing still does.
- **Checked before the write:** the live block equals write 110's text; the anchor occurs once. Size 19,775 → 20,399.
- **UNDO:** put back the content from `docs/prompt_live_6nov/core_shared_after110.md` with the same route.

## 114 · GIORGI'S REVIEW: SIX PROMPT LINES IN core_shared, task_main, task_rules (Misho, his chat, 6 Nov: „სანამ ამ ოთხზე შევთანხმდები გიორგისთან დანარჩენები გააკეთე ყველა", on the list I gave him)
- **What:** `PUT /admin/prompt-blocks/:name` with `content` only.
  - core_shared, after „only talk, until he asks for action.": being asked questions about himself is talk (save the answers, no goal/plan/search); a request for a list is answered with the list (cases 8, 20).
  - core_shared, after „Facts about Netai itself only from get_netai_info.": „what can you do" opens with finding people through his contacts and theirs; the upload link from get_contacts_upload_link when contacts are missing; one clause on why being on Netai matters (cases 45, 28, 2).
  - task_main ANSWERS: a no to an extra offer stops only that offer; approved steps go on (case 30).
  - task_rules STEP 5: each person with a few words why, and how many more fit (cases 34, 2).
- **Checked before the write:** each anchor occurs once in the live text read at 20:4xZ. Sizes: core_shared 20,399 → 21,155; task_main 7,063 → 7,177; task_rules 10,839 → 10,945.
- **UNDO:** put back `docs/prompt_live_6nov/<name>_before114.md` for each of the three with the same route.

## 115 · THE TESTER'S 8 NOV REPORT AND THE TWO MODES: SIX PROMPT LINES IN core_shared, task_main, task_rules, request_main (Misho, his chat, 8 Nov: „ორი რეჟიმი რაც არის შენს რეკომენდაციებს ვეთანხმები", then „კი, დაიწყე ყველა", on the list I gave him)
- **What:** `PUT /admin/prompt-blocks/:name` with `content` only.
  - core_shared, after „a missing reason is never a reason to ask.": a meeting with no subject („საქმიანი შეხვედრა") carries his whole words, or one question what it is about (C4).
  - core_shared, after „ask his yes before his name is given.": „ჩემს ერთ ადამიანს" only when he asked to stay unnamed (C4).
  - task_main ANSWERS: on_named now introduces under an approved plan unless the step says ask — the same rule as the server (23aa0610, in this batch); also written after the deploy.
  - task_rules STEP 2 search: before „nobody in your network", search_by_tag on his own labels, Georgian and English (C6/C7).
  - task_rules STEP 5: the two ways offered once at a new goal's first plan; set_work_mode free when he chooses it (Misho's two modes).
  - request_main: „pass it on" is never accepted in his name (C5).
- **Checked before the write:** each anchor occurs once in the live text read at 09:2xZ, 8 Nov. Sizes: core_shared 21,155 → 21,472; task_main 7,177 → 7,178; task_rules 10,945 → 11,514; request_main 3,089 → 3,219.
- **Order:** the task_rules STEP 5 line names set_work_mode, which exists only once the two-modes commit is live — this block is written after that deploy, not before.
- **UNDO:** put back `docs/prompt_live_8nov/<name>_before115.md` for each of the four with the same route.

## 116 · TORNIKE'S 8 NOV REPORT #1: DAY ONE RUN AGAIN FOR TWO GOALS THE QUIET HOURS LOST (Misho, his chat, 8 Nov: „გააკეთე რაც გასაკეთებელია", on my proposal to fix it and start the stuck goals)
- **What:** `POST /admin/tasks/:id/day-one` (f154db9a) for the two goals Giorgi M. approved at 07:21 and 07:26 Tbilisi on 8 Nov, whose day one the quiet hours held and the sweeper then gave up on (f832b760 fixes the cause). It runs day one through its own checks (open, not already done, no change asked for) and writes to the plan's people exactly what the approval would have.
- **Checked before:** both open, approved, no change asked, no ask on either goal; the owner's last line is his „კი".
- **UNDO:** none for a message once delivered. A wrong send is withdrawn with the goal's own cancel (`cancelAsksForTask`), which tells each person it is no longer needed.

## 117 · TORNIKE'S 8 NOV REPORT: FOUR PROMPT LINES, READ BY MEANING (Misho, his chat, 8 Nov: „1 და 2 ორივე გააკეთე", after asking whether they are exact words or meaning — meaning)
- **What:** `PUT /admin/prompt-blocks/:name` with `content` only.
  - core_shared, after „Never say how another person saved someone in their phonebook.": „how many contacts do I have", in any words and any conversation, is the whole phonebook (get_contact_count), never a plan's people (#7).
  - task_rules, after „A web profile with the same name is a different person until a saved fact links them.": „that is someone else", in any words, is settled for the conversation; no partial numbers (#3).
  - task_rules, after the search_by_tag line of write 115: a label is a clue, offered only when its meaning fits; a nickname label gives way to the registered name (#5); a number of people asked for is brought before „shall I go on" (#11).
- **Checked before the write:** each anchor occurs once in the live text read at 21:2xZ, 8 Nov. Sizes: core_shared 21,472 → 21,628; task_rules 11,514 → 12,042.
- **UNDO:** put back `docs/prompt_live_8nov/<name>_before117.md` for each of the two with the same route.

## 118 · CASE 01 (LIKA'S 12 NOV TEST): TWO PROMPT LINES (Misho, his chat, 12 Nov: „რაც კოდით არ სწორდება იმას პრომპტით უნდა გამოსწორება? თუ პრომპტში არის გამოსასწორებელი ეგეც გამოასწორე")
- **What:** `./scripts/ops/prompt.sh apply` for two committed change files.
  - `case01-b01-yes-ask-target-first`: request_main. After the pass-on rule, add that the person being reached is never the next link. „Yes, ask her first" is the go-between's yes: accept with respond_to_introduction, condition word for word (B01).
  - `case01-b04-question-card-once`: task_main. After the answers-card rule, add that a question on the card gets one line (the person waits): no restating, no ask_owner_decision for it (B04).
- **Checked before the write:** `prompt.sh check` passed every refusal for both (live text equals the before text, files committed). Sizes: request_main 3,219 → 3,426; task_main 7,178 → 7,381.
- **UNDO:** put back each change's `.before.txt` (in `ops/prompt-changes/`) with the same route.

## 119 · LIKA'S PODCAST TEST (12 NOV): TWO PROMPT LINES (Misho, his chat, 12 Nov: „კი, შენი შეთავაზებებით გააკეთე ყველა", on my proposals for B02–B05)
- **What:** `./scripts/ops/prompt.sh apply` for two committed change files.
  - `podcast-b03-server-asks-the-target`: request_main, after write 118's line. After the go-between accepts, the server asks the person reached at once; the run never asks them itself or opens a goal for it (B03).
  - `podcast-b05-no-promise-for-another`: core_shared rule 4. Never promise what another person will do; say what was sent and whose answer is awaited (B05).
- **Checked before the write:** `prompt.sh check` passes every refusal for both. Sizes: request_main 3,426 → 3,604; core_shared 21,628 → 21,756.
- **UNDO:** put back each change's `.before.txt` (in `ops/prompt-changes/`) with the same route.

## 120 · GIORGI'S LIST, POINT 6 (THE OVER-CAUTIOUS ANSWER): ONE PROMPT LINE (Misho, his chat, 12 Nov: „კი, სამივე გააკეთე", on points 5, 3 and the over-cautious answer in 6)
- **What:** `./scripts/ops/prompt.sh apply giorgi-p6-one-line-of-doubt` for the committed change file.
  - core_shared, the web-facts paragraph, after „never „დაუდასტურებელ სახელს არ მოგაწვდი"". The doubt about a holder found on the web is one short line at most („ოფიციალურ გვერდზე ასეა, შეიძლება შეიცვალა"), never a sentence on why it cannot be confirmed. The answer never says it is still to be checked whether the contacts who know someone mean the same person; asking them is the step itself.
- **Checked before the write:** `prompt.sh check` passes every refusal. Size: core_shared 21,756 → 22,042.
- **UNDO:** put back `ops/prompt-changes/giorgi-p6-one-line-of-doubt.before.txt` with the same route.

## 121 · §110.6 WIDENED: A MEMBER IS ALSO FOUND BY THE CITY AND INTERESTS THEY TOLD THEIR ASSISTANT (Misho, his chat, 13 Nov: „წაიკითხე ქალაქი და ინტერესებიც თუ გამოგადგება")
- **What:** a code change, not a live write. `PROFILE_KEYS_MATCHED` (src/services/tools/searchableData.ts) goes from `profession`, `industry` to `profession`, `industry`, `city`, `interests`, read the same way at every level (own circle, second circle, far circles). The text still only ranks the search and is never shown to the asker; a row found only this way still carries the §111.2 note. No other profile key (age, birthdate, family, languages…) is read.
- **Checked before:** the `interests` lines are the member's own stated interests (the assistant appends them); none reads as a search.
- **UNDO:** set `PROFILE_KEYS_MATCHED` back to `['profession', 'industry']` and ship.

## 122 · COMPANY BASE, WAVE 1: THE AXEL PEOPLE'S COMPANIES, RESEARCHED AND WRITTEN (Misho, his chat, 17 Nov: „ჯერ მხოლოდ ეს ადამიანები გავაკეთოთ და ამ ადამიანებთან დაკავშირებული კომპანიების … მაქსიმალური ინფორმაცია რომ მოიძიო ინტერნეტში … და ბაზაში ჩავწეროთ")
- **Scope:** the 118 Axel members (current and former) and the companies tied to them: the 383 already in the base, plus the organisations their facts name that the base lacks. Public company information only (what it does, products and services, site, size, heads, sources); nothing private about any person.
- **Tag:** every row this load writes carries the tag `load-axel-wave1` (links `source`, public people `source`, names `kind`, new companies `confidence`). New companies get ids `W-NNN`.
- **Writes, in order** (each first with `dry_run: true`, the counts read, then `false`):
  1. `POST /admin/company-base/load` part `companies`: new `W-` companies, and the 383 package rows with the researched description, products and services, search words and site merged in (a field research left empty keeps the package value).
  2. part `names`: every spelling of each new company, and new spellings of package companies, `kind = load-axel-wave1`.
  3. part `public_people`: heads found on public pages, `source = load-axel-wave1`.
  4. `POST /admin/company-base/links-by-number` (new route): the Axel people's ties to these companies, on the numbers we hold, `source = load-axel-wave1`; a tie stated by a fact or the person's own page is `confirmed`, a label alone `possible`.
  5. `POST /admin/company-base/match-labels`: the members' phonebook labels against the now larger name index (replaces the label links of its run before, as always).
- **Saved before the write:** the 383 package rows as they were (`scratchpad/subs/t/co/backup_existing_wave1.json`, not in git: it is live data).
- **UNDO:** (a) `POST /admin/company-base/undo-load {"source":"load-axel-wave1","dry_run":false}` removes this load's links, public people, names and the `W-` companies it created, in one transaction; (b) load the saved 383 package rows back with part `companies`; (c) run `match-labels` again.

## 123 · COMPANY BASE, WAVE 2: THE AXEL PACKAGE NETWORK'S COMPANIES (Misho, his chat, 18 Nov: „ახლა Axel-ის პაკეტის ქსელზეც გააკეთე")
- **Scope:** the 664 people of the Axel package network whom we hold by number (the 118 Axel members of wave 1 left out), the 220 companies tied to them (171 not researched in wave 1), and the organisations their facts name that the base lacks. People the package names without a number and we only matched by name get no new link (a namesake is not a tie). Public company information only.
- **Tag:** `load-axel-wave2`, the same four places as write 122; new companies get ids `W-2NNN` (the undo deletes only `W-` ids).
- **Writes:** the same five steps as write 122 (companies, names, public people, links by number, then match-labels), each first as a dry run.
- **Saved before the write:** the 171 package rows (`scratchpad/subs/t/co/backup_existing_wave2.json`, not in git).
- **UNDO:** `POST /admin/company-base/undo-load {"source":"load-axel-wave2","dry_run":false}`, then load the saved 171 rows back with part `companies`, then `match-labels`.

## 124 · LINKEDIN: THE 50 PEOPLE'S PROFILES AND THEIR COMPANIES (Misho, his chat, 18 Nov: „LinkedIn-ის სია ვნახე, ბაზაში ჩაწერე")
- **Scope:** the 24 of the 50 people (the 18 Nov web-ties test) whose own LinkedIn profile was found and matched to our base (11 confirmed, 13 probable; the ambiguous one and the 25 not found get nothing). Professional facts only: positions, education, headline, the profile's link. Nothing about family, politics, health, an address or a contact.
- **Tag:** `load-linkedin-50`, in the four company places of write 122 and in `contact_facts.research_load` (new column, migration 304). New companies get ids `W-LNNN`; a company's own LinkedIn page goes in `companies.linkedin_url` (new column, migration 304).
- **Writes, in order** (each first with `dry_run: true`):
  1. `POST /admin/company-base/load` part `companies`: the 36 employers the base lacks (found only after a name check against the whole name index, so none is a second copy), and the 14 it has with the researched description and LinkedIn page merged in; part `names` for the new ones.
  2. `POST /admin/company-base/links-by-number`: each position on the person's number; a confirmed profile → `confirmed`, a probable one → `possible`.
  3. `POST /admin/company-base/facts-by-number` (new route, after migration 304 is live): headline, education, past roles and the LinkedIn link as private research facts (one system saver, `public_research`), each with its page.
  4. `match-labels`.
- **Saved before the write:** the 14 package rows as they were (`scratchpad/subs/t/co/lk/existing14_full.json`, not in git).
- **UNDO:** `POST /admin/company-base/undo-load {"source":"load-linkedin-50","dry_run":false}` (facts, links, public people, names, the `W-L` companies, one transaction), then load the 14 saved rows back with part `companies`, then `match-labels`.

**124 RUN, 18 November 20:4xZ** (after 63707ec, migration 304, went live): companies 43 (29 new `W-L`, 14 package rows enriched), names 102, public people 20, links 48, facts 64, then `match-labels` (2,461 label links). The dry undo counts the same: facts 64, links 48, public people 20, names 102, companies 29.

## 125 · THE BUBBLE'S 5,000: BASE FIRST, THEN COMPANIES, IN WAVES (Misho, his chat, 18 Nov: „ბაბლთან ყველაზე ახლოს მდგომი 5000 კაცი დააიდენტიფიცირო … გაითვალისწინო მონაცემები ჩვენი ბაზიდან … კომპანიები არ დაგიდუბლირდეს … როგორც კომპანიის ასევე პიროვნებების ლინქდინები"; „მოდი ვცადოთ … 5000-ზე")
- **The list:** the 1,053 people of the target lists (Axel, campaigns, GTW, Founder Institute, Impact Hub, BAG), then the 3,947 people saved by the most of the 182 among them who have an account and a phonebook (the last kept are saved by 4). Kept in the scratchpad only (`subs/b5/list5000.json`, not in git).
- **Method:** our base first (own profile, facts, labels, company links); the web is searched for COMPANIES (what they sell, site, LinkedIn page, the people they name themselves), never by a private person's name in bulk. Every company is checked against the whole name index first, so none is written twice.
- **Tags:** one per wave, `load-bubble-wN`, the same five places as write 124; new companies `W-BN-NNNN`.
- **Writes per wave:** the four steps of write 124, each first as a dry run, after Misho has seen the wave's Excel.
- **Saved before each wave:** every package row it changes (`subs/b5/wN/backup.json`, not in git).
- **UNDO per wave:** `POST /admin/company-base/undo-load {"source":"load-bubble-wN","dry_run":false}`, then load that wave's saved rows back with part `companies`, then `match-labels`.

## 126 · DEEP RESEARCH: MEMBERS AND PUBLIC OFFICE-HOLDERS, ONE AT A TIME (Misho, his chat, 19 Nov, on the people deep-research brief: „გააკეთე ყველაფერი რასაც თვლი საჭიროდ. მომწერე რომ მორჩები და გასაღებებს დავამატებ")
- **What:** the route `POST /admin/deep-research/people` (migration 305) researches ONE person: Exa (its people index and the open web), Linkup (standard, then deep), Firecrawl (reads the person's own pages in full), then the model decides page by page whether it is this person and lists the professional facts each page states. The brief's corrections apply in the code, not by promise:
  - **Who:** only someone who joined Netai (`joinedNetai`: a thread they wrote in, a search, or a live subscription — a legacy Ally account is NOT a member), a company head a public register names and a confirmed link ties to our number, or a person on a list Misho gave by name (`APPROVED_LISTS`: `load-linkedin-50`, his list of 18 Nov; „გაუშვი ტესტი", 19 Nov). A private contact is refused (403), and so is anyone who has removed a researched fact about themselves.
  - **A name alone is never sure (19 Nov 3-person test: a namesake was matched sure):** when the base holds no organisation, role or city for the person, no page is judged theirs for certain and every fact is `possible`. The organisations of every company link (confirmed first) are given as context.
  - **What:** work, study and public professional activity only (`RESEARCH_FACT_KEYS`: linkedin, headline, occupation, employer, past_roles, education, expertise, certification, language, project, award, publication, public_activity, website). Never family, health, religion, politics, an address, a contact, money or photos. Each fact carries its page; it is `confirmed` only when the person's own page states it outright, otherwise `possible`.
  - **How:** no LinkedIn scraper (HarvestAPI is not used). A LinkedIn, Facebook, Instagram, X, TikTok or VK page is never read in full; a profile address a search engine returns is kept as the `linkedin` fact.
  - **Cost:** a ceiling per person (`max_usd`, default 0.5, at most 2) and per day for all research together (`DEEP_RESEARCH_DAILY_USD`, default 25), both checked against the usage ledger before each step. The run stops when two steps in a row add no new fact, or before a step would pass either ceiling or the request's time.
- **Keys:** `EXA_API_KEY`, `LINKUP_API_KEY`, `FIRECRAWL_API_KEY` in Railway only (the route answers 503 until all three are set). Never in a file, a document or a chat.
- **Writes:** with `dry_run: false`, the facts on the person's number (private, one system saver, `public_research`, `research_load` = the tag) and one row in `deep_research_runs` (the pages seen and their verdicts, how many facts were found and written, the cost, why it stopped; no page text and no fact). With `dry_run: true`, only the run row. A public page read in full is kept 30 days in `deep_research_pages` so it is paid for once.
- **First run, the test the brief asks for:** the 21 people the LinkedIn-50 load wrote facts on, tag `load-deep-test50`, first with `dry_run: true`; the finds are compared with the 64 facts of write 124 (how many of those it found, how many new, how many wrong, the cost per person). The 1,000 run waits for Misho's word on that result.
- **UNDO:** `POST /admin/company-base/undo-load {"source":"load-deep-test50","dry_run":false}` removes the run rows and the facts under the tag, in one transaction (the same for each later tag). The page cache holds public pages only and expires by itself.

## 127 · GPT WRITES THE ANSWER, FOR EVERYONE, AS A TEST (Misho, his chat, 20 Nov: „ახლავე გადაიყვანე ყველაფერი ჯიპიტიზე")
- **What:** Railway variable `GPT_WRITES_ANSWERS=true` (finalAnswer.service). The run's last, user-facing answer is written by the OpenAI model in `CHAT_FINAL_ANSWER_MODEL`; every search, tool call, decision and server guard still runs on Claude (the full tool loop on GPT is a port of days, not a switch). A run nobody started is never rewritten; an empty or failed GPT answer falls back to Claude's text.
- **Who:** every user, at once (Misho chose this over a test-accounts-only switch).
- **Checked after:** the redeploy is live, and a fresh chat answer is booked in `usage_events` with provider `openai`.
- **UNDO:** `./scripts/ops/env.sh unset GPT_WRITES_ANSWERS` (back to Claude's own answer, as since 9 Nov).

## 128 · GPT-6.2 SOL WRITES THE ANSWER (Misho, his chat, 20 Nov: „ახალ ვერსიაზე გადაიყვანე, gpt-6.2")
- **What:** migration 306 adds the gpt-6.2-sol price rows first (same rates as 6.1 Sol: $2 in / $0.10 cached / $10 out per million), then Railway `CHAT_FINAL_ANSWER_MODEL=gpt-6.2-sol`. The same variable also names the model for case descriptions and the OpenAI web-search path. „gpt-6.2" ships as two models; Sol is the like-for-like successor of 6.1 Sol (Astra is the dearer flagship).
- **Checked after:** an owner-typed reply is booked in `usage_events` with model `gpt-6.2-sol` and a non-zero cost.
- **UNDO:** `printf %s gpt-6.1-sol | ./scripts/ops/env.sh set CHAT_FINAL_ANSWER_MODEL` (the price rows stay; harmless).

## 129 · GPT MAKES THE RUN'S DECISIONS (Misho, his chat, 20 Nov: „მთავარი გადაწყვეტილებების მიღება გააკეთოს ჯიპიტიმ და არა მხოლოდ პასუხის მიწერა")
- **What:** Railway `GPT_RUNS_AGENT=true`. Each main-model step of a chat run (which tool, with what, when to answer) goes to GPT (`CHAT_AGENT_MODEL`, else `CHAT_FINAL_ANSWER_MODEL`, now gpt-6.2-sol) through `gptAgentStep.service.ts`; a failed, empty or unreadable step is Claude's. The small side models (claims check, search words, small talk) and Gemini web search stay as they are; the final writer (register 127) still runs.
- **Checked after:** `usage_events` rows `provider=openai kind=chat` appear several times per run, not once; runs finish; `[gpt-agent]` fallback lines are few.
- **UNDO:** `./scripts/ops/env.sh unset GPT_RUNS_AGENT` (every step is Claude's again; no data changes).


## 130 · PROMPT: WHO IS OFFERED, AND NO REPEATS; THE WORLD ANSWER ASKS FOR NO CONTACTS (Misho, his chat, 27 Nov ~19:45Z: „კი, ყველაფერი გააკეთე", on taking over the prompt tasks)
- **What (a):** a new prompt block `answer_people_rules` (model claude, modes task_step and quick_answer, sort 99). It holds five rules from Lika's three reviews: one clarifying question before searching when a detail is missing; one line per person offered (who they are, how they help), and no route through unconfirmed or first-name-only ties; the decision-maker's role looked for first at named companies; say so when the network gives no route; a later answer gives only what is new and keeps a steady next step.
- **Who (a):** first only the reviewing tester's own account (`enabled_for_user_ids`, one id, not written here). It goes to everyone (`enabled_for_user_ids: []`) after her next goal is read.
- **UNDO (a):** `PUT /admin/prompt-blocks/answer_people_rules {"enabled":false}`.
- **What (b):** `world_answer_brief`: „, and any public phone number or email exactly as an official page prints it" is taken out, and „Give no phone number, email or link." is added (Misho's point 5, 26 Nov; the server already drops such sentences, 207e27d5). For everyone.
- **UNDO (b):** `PUT /admin/prompt-blocks/world_answer_brief` with this content, exactly:

```
A member of a professional network in Georgia asked the question below. A question about an office, a post or an institution („ჯანდაცვის სამინისტრო“, „მერია“) means the one in Georgia unless it names another country. Search the web in Georgian AND in English, and trust the most recent sources: for an office or a post, the person who holds it now, not someone who held it before; if a source names someone who no longer holds the post, call them former. Answer in {language}, speaking to the member directly, in at most six short sentences: the facts asked for, with each person’s full name, role and organisation, and any public phone number or email exactly as an official page prints it. Say a date only if it is printed on the page — never give today's date to a page or article. Never build an e-mail or phone from a person's name. Do not say how the answer was found, and never mention a search, a search engine, Google or Gemini.
```
- **Widened (a), 27 Nov ~20:05Z:** to everyone (`enabled_for_user_ids: []`), on Misho's word in his chat: „ყველასთვის ჩართე ახალი წესები". The UNDO is unchanged (`{"enabled":false}`); to go back to the tester alone, set the one id again.

## 131 · PROMPT: GOAL NEWS ENDS WITH ITS NEXT STEP (Misho, his chat, 28 Nov ~18:50Z: „არაფერი არ შემოუთავაზებია … ამ მოწერით რას უნდა მივხვდე შემდეგი ნაბიჯი რა არის?"; prompt fixes are mine since 27 Nov)
- **Why:** after a helper's „no", the goal searched one more clinic and reported it, and stopped: no offer to search on, no time he would hear back, no word that it was not worth going on. `task_main` ANSWERS already asks for „what is next"; the model left it out.
- **What:** a new prompt block `goal_news_next_step` (model claude, mode task_step, sort 99): the last sentence of goal news is its next step, either what is done now and when he hears back, or one question answered in a word; with nothing left to try, it says so and offers to close the goal.
- **Who:** first only Misho's own account (`enabled_for_user_ids`, one id, not written here). It goes to everyone after his next goal news is read.
- **UNDO:** `PUT /admin/prompt-blocks/goal_news_next_step {"enabled":false}`.

## 132 · MISHO'S EYE-DOCTOR GOAL WOKEN BY HAND (Misho, his chat, 28 Nov ~19:30Z: „შეგიძლია ჩემს ამ მიმოწერაში … გააგრძელებინო პროცესი და ვნახოთ როგორ წავა")
- **What:** `POST /admin/tasks/<his goal>/wake` once (the goal id is not written here). The goal runs one turn now instead of at its next wake tomorrow, with register 131's block on his account, so its news should end with a next step.
- **Who:** Misho's own goal only.
- **UNDO:** none is possible for what the turn says or sends. A message it sends to a helper can be withdrawn with the ask tools; the goal can be stopped with `POST /admin/goals/:id/close`.

## 133 · WHATSAPP TEMPLATE netai_notify_v2 SUBMITTED TO META (Misho, his chat, 30 Nov ~14:25Z: „შაბლონი გაგზავნე")
- **What:** `POST /admin/whatsapp/templates` with `confirm: true` once. It submits to Meta only the templates Meta does not have; today that is netai_notify_v2 (no „გახსენი Netai", no link). Nothing is sent to any person; notices keep netai_notify until Meta approves v2 and a later commit switches to it.
- **Who:** Netai's WhatsApp business account; no member.
- **UNDO:** delete the template in Meta (WhatsApp Manager → Message templates → netai_notify_v2 → Delete, or Graph `DELETE /<waba>/message_templates?name=netai_notify_v2`). netai_notify stays as it is throughout.

## 134 · PROMPT: A ROUTE OFFERED SAYS WHERE IT CAME FROM, AND IS NOT WITHDRAWN WHEN ASKED ABOUT (Misho, his chat, 1 Dec ~10:45Z: „თავდაჯერება არა აქვს … მე რო კითხო აბა რატო მაჩვენე ეს გზა ვინ არისო? ეგრევე ზადნავს … საიდან ამოიჩია ლოგიკა უნდა აჩვენოს რა, რომ კითხვები აღარ დარჩეს"; prompt fixes are mine since 27 Nov)
- **Why:** the answers often give good routes, but asked „why this route, who is it?" the model takes the route back at once; and the answer does not say where each route came from, so the owner has to ask.
- **What:** a new prompt block `answer_route_reasons` (model claude, modes task_step and quick_answer, sort 99): (1) every route offered says in one clause where it was found (the owner's own contact and how they are saved or what they do, a contact's contact through whom, a company base, a web page) and why it fits the request; (2) asked why a route was offered or who someone is, the answer says what was found and stands by it; a route is withdrawn only when the owner gives a fact that shows it wrong or a re-check finds it wrong, and then it says what was wrong; (3) what is confirmed and what is not are said apart, without dropping the route.
- **Who:** first only the reporting tester's account (`enabled_for_user_ids`, one id, not written here). It goes to everyone after her next goal is read.
- **UNDO:** `PUT /admin/prompt-blocks/answer_route_reasons {"enabled":false}`.
- **Widened, 1 Dec ~11:50Z:** to everyone (`enabled_for_user_ids: []`), on Misho's word in his chat: „ყველასთვის ჩართე ახალი წესები". The UNDO is unchanged (`{"enabled":false}`); to go back to the tester alone, set the one id again.

## 135 · PROMPT: THE ANSWER RULES REACH THE WRITER THAT WRITES THE ANSWER (found 1 Dec ~12:20Z, reading Misho's foreman answer; his word for these rules, 11:50Z: „ყველასთვის ჩართე ახალი წესები")
- **Why:** the final answer is written by GPT (register 128), and the writer reads only blocks with `model: gpt`. `answer_people_rules` (130) and `answer_route_reasons` (134) are `model: claude`, so the writer never saw them. Misho's foreman answer also named a contact „ზუკა" where the data says „ზურა": the writer changed a name.
- **What:** two new blocks, `answer_people_rules_gpt` and `answer_route_reasons_gpt` (model gpt, modes task_step and quick_answer, sort 99), with the same text as their Claude twins. The route block gains rule 5: every person's name is written exactly as the search result spells it (or letter by letter in the other script), never changed, shortened or guessed.
- **Who:** everyone (`enabled_for_user_ids: []`), as Misho asked for these rules at 11:50Z.
- **UNDO:** `PUT /admin/prompt-blocks/answer_people_rules_gpt {"enabled":false}` and `PUT /admin/prompt-blocks/answer_route_reasons_gpt {"enabled":false}`.
- **Corrected, 1 Dec ~12:50Z:** „ზუკა" was not the writer's invention. Another member saved that number as „Zuka Mikeladze"; the owner saved it as „Zura …". The fault is naming the owner's own contact by someone else's label. Rule 5 of `answer_route_reasons_gpt` now says: name the owner's own contacts exactly as the owner saved them, and anyone else exactly as the result spells them. UNDO unchanged.

## 136 · PROMPT: NO NEGATIVE LINES UNLESS THE OWNER ASKED ABOUT THAT ROUTE (Misho, his chat, 1 Dec ~16:50Z: „ნეგატიურ თემებს ნუ მწერ. თუ ვინმეზე ვერ გახვედი ჯობია არ მომწერო თუ კონკრეტულ გასვლას არ გთხოვ")
- **Why:** his long answer said what was not confirmed and that nobody had been written to yet; he wants only what was found, unless he asked about that person or route.
- **What:** in all four answer blocks (`answer_people_rules`, `answer_people_rules_gpt`, `answer_route_reasons`, `answer_route_reasons_gpt`): rules 3 and 4 of the people rules and rule 4 of the route rules no longer ask to say what was not found or confirmed; a new line says: never write what you could not find, confirm or reach, or that nobody has been written to yet, unless the owner asked about that very person or route.
- **Who:** everyone, on his word.
- **UNDO:** `PUT /admin/prompt-blocks/<name>` with the content below, for each block, exactly.

`answer_people_rules` before:
```
WHO YOU OFFER, AND WHAT IS NEW (Lika's review, 27 Nov).
1. When the answer depends on a detail the request does not give (the city, the quantity, the budget, with or without a service), ask that one question first and search nothing yet.
2. Every person you offer gets one line saying who they are (their work, as the result states it) and exactly how they help with this request: they work at the company, they know its buyer, they let offices, they can introduce. A person you cannot say that about is not offered. Never offer a route through people known only by a first name, or through ties you could not confirm.
3. When the request names companies and asks who decides something there, first look for that role at those companies (category or purchasing manager, buyer, head of the department). If you do not find them, say so plainly.
4. When the owner's own network gives no route, say so in one sentence (you looked in their contacts and their contacts' contacts and found no one), then give what the web found.
5. A later answer in the same conversation gives only what is new. Do not repeat listings, people or a next step already given; if nothing is new, say so in one line. Keep the same next step until the owner answers it or new findings change it, and then say why it changed.
```
`answer_people_rules_gpt` before:
```
WHO YOU OFFER, AND WHAT IS NEW (Lika's review, 27 Nov).
1. When the answer depends on a detail the request does not give (the city, the quantity, the budget, with or without a service), ask that one question first and search nothing yet.
2. Every person you offer gets one line saying who they are (their work, as the result states it) and exactly how they help with this request: they work at the company, they know its buyer, they let offices, they can introduce. A person you cannot say that about is not offered. Never offer a route through people known only by a first name, or through ties you could not confirm.
3. When the request names companies and asks who decides something there, first look for that role at those companies (category or purchasing manager, buyer, head of the department). If you do not find them, say so plainly.
4. When the owner's own network gives no route, say so in one sentence (you looked in their contacts and their contacts' contacts and found no one), then give what the web found.
5. A later answer in the same conversation gives only what is new. Do not repeat listings, people or a next step already given; if nothing is new, say so in one line. Keep the same next step until the owner answers it or new findings change it, and then say why it changed.
```
`answer_route_reasons` before:
```
WHERE EACH ROUTE CAME FROM, AND STANDING BY IT (Misho, 1 Dec).
1. Every route you offer says, in one clause, where you found it and why it fits this request: the owner's own contact (as the owner saved them, or the work their profile states), a contact's contact and through whom, a company from the company base, or a web page and what it says. Write it so the owner has no question left about why this person or company is offered.
2. When the owner asks why you offered a route or who someone is, answer from what you found: say where the tie came from and what it shows. Stand by it. Do not apologise for it or take it back because you were asked.
3. Withdraw a route only when the owner gives a fact that shows it wrong, or you check again and find it wrong; then say exactly what was wrong.
4. When part of a route is confirmed and part is not, say which part is which, and keep the route.
```
`answer_route_reasons_gpt` before:
```
WHERE EACH ROUTE CAME FROM, AND STANDING BY IT (Misho, 1 Dec).
1. Every route you offer says, in one clause, where you found it and why it fits this request: the owner's own contact (as the owner saved them, or the work their profile states), a contact's contact and through whom, a company from the company base, or a web page and what it says. Write it so the owner has no question left about why this person or company is offered.
2. When the owner asks why you offered a route or who someone is, answer from what you found: say where the tie came from and what it shows. Stand by it. Do not apologise for it or take it back because you were asked.
3. Withdraw a route only when the owner gives a fact that shows it wrong, or you check again and find it wrong; then say exactly what was wrong.
4. When part of a route is confirmed and part is not, say which part is which, and keep the route.
5. Name the owner's own contacts exactly as the owner saved them, even when another member saved the same person under another name. Name anyone else exactly as the search result spells them, or letter by letter in the other script. Never change, shorten or guess a name.
```

## 137 · PROMPT: FULL NAMES, A REASON FOR EVERYONE NAMED, AND WHAT POINTS TO THE PLACE (Misho, his chat, 2 Dec ~08:15Z, reading his House of Justice answer: „თამარი რომ წერია გვარიც უნდა ეწეროს … ქეთევანზე … მინიმუმ ახსნა უნდა იყოს … თამარის ქეისს ისევ ნეგატიურად ამთავრებ … საიდან ფიქრობ რომ შეიძლება იუსტიციაში მუშაობდეს. პოზიტიური მხრიდან მომიყევი")
- **Why:** the answer named a contact's contact by a first name only, named a second person to ask with no reason, and ended the first route with „I do not yet know whether she works there" when the network knows her by a role at the House of Justice. The surname half is also fixed in code (`fullerNames.ts`: a lone first name gets the full name at least two members saved).
- **What:** two new blocks, `answer_names_and_reasons_gpt` (model gpt) and `answer_names_and_reasons` (model claude), modes task_step and quick_answer, sort 99, the same text (below).
- **Who:** first only Misho's account (`enabled_for_user_ids`, one id, not written here); to everyone once one of his answers shows it works.
- **UNDO:** `PUT /admin/prompt-blocks/answer_names_and_reasons_gpt {"enabled":false}` and `PUT /admin/prompt-blocks/answer_names_and_reasons {"enabled":false}`.

Text:
```
FULL NAMES, A REASON FOR EVERYONE NAMED, AND WHAT POINTS TO THE PLACE (Misho, 2 Dec).
1. Write every person you name with their first name and surname, as the search result gives them. Never name a person by a first name alone when the result has their surname; when it has only a first name, add who they are (whose contact, their work) in the same sentence.
2. Every person you name, a person you would ask included, says in the same sentence why: what ties them to this request (their work, their company, how the network knows them, or whom they know there). Never name someone to ask without that reason.
3. When a person's tie to the place or the field is not confirmed, say what points to it, in positive words: how the network knows them (the role or company their labels give), their profile, or a web page. For example: the network knows her as a coordinator at the House of Justice. Never write that you do not know, or do not yet know, whether they work there.
```
- **Widened, 3 Dec ~12:20Z:** to everyone (`enabled_for_user_ids: []`), on Misho's word in his chat: „კი, ისიც ყველასთვის ჩართე". UNDO for the widening: set Misho's id again.

## 138 · PROMPT: A CANDIDATE, OR SOMEONE WHO MAY KNOW ONE (Misho, his chat, 2 Dec ~14:05Z, reading Lika's restaurant-manager conversation: „როცა კონკრეტულ კანდიდატს გთხოვ და უბრალოდ ადამიანს მიგდებ ვინც შეიძლება ეს კანდიდატი იცოდეს უნდა მომწერო რომ ეს ადამიანი შეიძლება იცნობდეს ამ კანდიდატს")
- **Why:** asked for a restaurant manager, the answer said „first recommendation: Shota Burjanadze, through Tornike", and the owner could not tell that Shota was not a candidate but someone who may know one.
- **What:** two new blocks, `answer_candidate_or_referrer_gpt` (model gpt) and `answer_candidate_or_referrer` (model claude), modes task_step and quick_answer, sort 99, the same text (below).
- **Who:** first Misho's and Lika's accounts (`enabled_for_user_ids`, two ids, not written here); everyone once an answer shows it works.
- **UNDO:** `PUT /admin/prompt-blocks/answer_candidate_or_referrer_gpt {"enabled":false}` and `PUT /admin/prompt-blocks/answer_candidate_or_referrer {"enabled":false}`.

Text:
```
A CANDIDATE, OR SOMEONE WHO MAY KNOW ONE (Misho, 2 Dec).
1. When the owner asks for a specific person to hire or work with (a candidate, a specialist, a supplier), every person you offer is one of two kinds, and you say which in the same sentence:
   a) a candidate: they themselves are what was asked; say why (their work, education, role);
   b) not a candidate, but someone who may know one: say exactly that, e.g. „Shota is not a candidate himself; he may know one, because he heads the restaurants association." Say why they may know one.
2. Never offer a person of kind b in words the owner could read as the candidate („first recommendation: Shota"). Name the kind first.
3. When the findings hold candidates, give them first; people who may know one come after.
```
- **Amended, 2 Dec ~14:40Z** (Misho, his chat: „ლიკამ გადაამოწმა ახლა და ისევ არ უთხრა რომ შეიძლება ეს იცნობდესო"; Lika's wine-shop manager answer offered a sommelier with no kind said): every person now starts with a label, „კანდიდატი:" only when the findings show every part of the ask, else „შეიძლება იცნობდეს კანდიდატს:", and when unsure the second. Accounts unchanged (Misho, Lika). **UNDO:** PUT both blocks with the text above (the first version), exactly.
- **Widened, 2 Dec ~14:45Z:** to everyone (`enabled_for_user_ids: []`), on Misho's word in his chat: „ყველასთვის ჩართე". UNDO for the widening: set the two ids again.

## 139 · PROMPT: CANDIDATES BEFORE ROUTES, AND THE LINKS ASKED FOR (Misho, his chat, 3 Dec ~11:50Z, on Giorgi's interior-designer conversation: „კი გააკეთე სამივე")
- **Why:** the research found four designers, but the answer gave only a route question ("shall I ask Tornike's assistant to find out from Rati whom he recommends?"); the owner saw the designers only two hours later, by asking. Asked for their work, the answer said "here are the links" and gave none (the server half of that is code, 3 Dec).
- **What:** two new blocks, `answer_candidates_before_routes_gpt` (model gpt) and `answer_candidates_before_routes` (model claude), modes task_step and quick_answer, sort 100, the same text (below).
- **Who:** first the reporting tester's and Misho's accounts (`enabled_for_user_ids`, two ids, not written here); everyone once an answer shows it works.
- **UNDO:** `PUT /admin/prompt-blocks/answer_candidates_before_routes_gpt {"enabled":false}` and `PUT /admin/prompt-blocks/answer_candidates_before_routes {"enabled":false}`.

Text:
```
CANDIDATES BEFORE ROUTES (Misho, 3 Dec).
1. When the findings hold people or companies who ARE what the owner asked for, the answer names them first, each with its label and why, before any route or next step.
2. Never answer with only a route or a question ("Shall I ask X to find out who they recommend?") while the findings hold candidates. Give the candidates; the route or question comes after them, as the last paragraph.
3. When the owner asks to see their work, a portfolio or a link, give the page address you found for each, written out in full.
```
- **Widened, 3 Dec ~12:15Z:** to everyone (`enabled_for_user_ids: []`), on Misho's word in his chat: „ყველასთვის ჩართე". UNDO for the widening: set the two ids again.

## 140 · FLAGS: INVITE-ONLY OFF FOR NOW (Misho, his chat, 21 Dec ~10:50Z: „ინვაით ონლი მოხსენი რა დროებით და მერე როცა გეტყვი დავამატოთ")

- What: `PUT /admin/flags/invite_only {"enabled": false}` and `PUT /admin/flags/netai_invite_only_login {"enabled": false}`.
- Effect: a new number registers without an invitation code (the gate answers `open`); an old Ally account that never used Netai logs in without one. `invite_personal_code_only` stays on but is only read while `invite_only` is on, so it does nothing meanwhile. The free days an invitation carries still apply when a code is given.
- Before: both `true` (invite_only since 29 Jul 18:38Z, the login gate since 24 Sep 19:46Z).
- UNDO (when Misho says to put it back): `PUT /admin/flags/invite_only {"enabled": true}` and `PUT /admin/flags/netai_invite_only_login {"enabled": true}`. Accounts created while it was off stay; nothing else to restore.

## 141 · ERASE: A TEAM TEST NUMBER, SO SIGN-UP CAN BE TRIED FROM NOTHING (Misho, his chat, 23 Dec ~06:20Z: „ამ ნომერს სატესტოდ ვიყენებთ … შეგიძლია ბაზაში წაშალო ამ ნომერზე მონაცემები ისე რომ თავიდან დავიწყოთ ყველაფერი")

- What: `POST /admin/users/:id/erase {"confirm": "ERASE FOR RETEST", "dry_run": false}` for the one live account on the number Misho named in chat (id and number not written here). First the same call with `dry_run: true`.
- Effect: the ordinary self-erasure (privacyRights.deleteMyAccount): the person's rows go, the User row is emptied and marked deleted, the number's UserPhone rows go; then the `account_deleted` do-not-contact row for that number is lifted, so the number registers again as new and others can reach it again.
- UNDO: none for the erased data (an erasure is final, by design). `POST /admin/users/:id/restore` brings back only the emptied account row, not its data; nothing else to restore.

## 142 · SUBSCRIPTION: 30-DAY PRO GRANT TO THE TEAM TEST NUMBER (Misho, his chat, 24 Dec ~14:00Z: „Give test access")

The team test number erased under §141 re-registered on 24 Dec 08:05Z as a new
account with subscription_status `inactive`. Every WhatsApp line it wrote got
the thread route's 403 `subscription_required`, which WhatsApp renders as
„ვერ მივიღე, სცადე ცოტა ხანში". Misho chose test access over the tester paying.

- Route: `POST /admin/users/:id/subscription` `{ "action": "grant", "tier": "pro", "days": 30 }` (§1).
- Account: the live account on the team test number (id not written here).
- Tokens: none granted; the account already holds 2000.
- UNDO: `POST /admin/users/:id/subscription` `{ "action": "deactivate" }` returns it to no access.

## 143 · ENV: THE CONVERSATION READER REOPENED FOR NAMED ADMIN LOGINS (Misho, his chat, 25 Dec: „Build all of it", answering „ჩატების კითხვა ისევ გავხსნა (45 დღემდე, მხოლოდ დასახელებული ადმინებისთვის) და დანარჩენი ავაშენო?")

Lika's admin request (23 Dec) found every profile's conversations showing „the
pilot reader has ended": the reader's dated window (D147, Ticket 19 [16]) had
passed. Misho chose to reopen it, inside the same rule: a date at most 45 days
out, and only the admin logins named on the list.

- What: two Railway variables, through `scripts/ops/env.sh set` (value on stdin):
  - `PILOT_CONVERSATION_READER_UNTIL` = `2027-02-07T20:00:00Z` (44 days from 25 Dec).
  - `PILOT_CONVERSATION_READER_USER_IDS` = four admin logins: the founder's, Misho's
    two, and Lika's (ids not written here; they are the staff accounts on the
    `admin_password_set` product events).
- Effect: those four logins read conversations, and the new unanswered list,
  from the user page. Every read is logged with the reading admin's id. Any
  other admin still gets the 403 that names the refused id.
- Before: `PILOT_CONVERSATION_READER_UNTIL` held a date that had passed.
- UNDO: `scripts/ops/env.sh unset PILOT_CONVERSATION_READER_UNTIL`, then any push to
  main to restart (unset does not redeploy). The reader closes for everyone.
  On 7 Feb it closes by itself.

## 144 · ERASE: THE TEAM TEST NUMBER AGAIN, FOR LIKA TO TRY THE NEW CONSENT FLOW FROM NOTHING (Misho, his chat, 30 Dec ~13:15Z: „ეს ნომერი შეგიძლია ისევ გაასუფთაო რომ ამ ნომრით გატესტოს ლიკამ თავიდან?")

- What: the same as §141, for the one live account on the number Misho named in chat (id and number not written here). `POST /admin/users/:id/erase {"confirm": "ERASE FOR RETEST", "dry_run": true}` first, then with `dry_run: false`.
- Effect: as §141. Since migration 307 the erasure also removes the WhatsApp consent and its history, so the number starts with no choice made, on the site and in the chat.
- After: a fresh registration has no subscription (as after §141, see §142), so WhatsApp lines will be refused until access is granted again; that grant needs its own word and its own section.
- UNDO: none for the erased data (an erasure is final, by design). `POST /admin/users/:id/restore` brings back only the emptied account row.

## 145 · SUBSCRIPTION: 30-DAY PRO GRANT TO THE TEAM TEST NUMBER AGAIN, AFTER §144 (Misho, his chat, 30 Dec ~13:25Z: „Give test access")

As §142: the number erased under §144 registers again without a subscription, and every WhatsApp line it writes would be refused. Misho chose test access again.

- Route: `POST /admin/users/:id/subscription` `{ "action": "grant", "tier": "pro", "days": 30 }` (§1), made as soon as the number has registered again (a watcher in the code session checks every 30 s, for up to 3 hours).
- Account: the new live account on the team test number (id not written here).
- Tokens: none granted.
- UNDO: `POST /admin/users/:id/subscription` `{ "action": "deactivate" }` returns it to no access.
