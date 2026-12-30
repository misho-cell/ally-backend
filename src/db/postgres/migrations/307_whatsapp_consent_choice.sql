-- 307: consent to WhatsApp asked once, on the site or in the chat (Lika's task,
-- 30 Dec, through Misho). The site and the chat read and write one status per
-- person. Besides yes and no, a person may put the choice off („მოგვიანებით"),
-- and the chat asks at most once.

ALTER TABLE whatsapp_consent ADD COLUMN IF NOT EXISTS postponed_at TIMESTAMPTZ;
-- Which wording the person answered (see whatsappConsent.service).
ALTER TABLE whatsapp_consent ADD COLUMN IF NOT EXISTS text_version TEXT;
-- The chat's one question: when it was asked, and when anything came back to it.
ALTER TABLE whatsapp_consent ADD COLUMN IF NOT EXISTS chat_asked_at TIMESTAMPTZ;
ALTER TABLE whatsapp_consent ADD COLUMN IF NOT EXISTS chat_answered_at TIMESTAMPTZ;
-- The person's first line, kept while the question waits, so they never type it twice.
ALTER TABLE whatsapp_consent ADD COLUMN IF NOT EXISTS held_line TEXT;

-- Every choice, in order: given, declined, put off, taken back. The row above
-- is the current state; this is how it got there.
CREATE TABLE IF NOT EXISTS whatsapp_consent_events (
  id           BIGSERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL,
  choice       TEXT NOT NULL CHECK (choice IN ('granted', 'declined', 'postponed')),
  source       TEXT NOT NULL,
  text_version TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_consent_events_user
  ON whatsapp_consent_events (user_id, created_at DESC);
