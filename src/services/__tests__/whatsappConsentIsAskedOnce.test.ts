/**
 * Lika's task, 30 Dec (through Misho): consent to WhatsApp is asked once — on
 * the site before the chat, or in the chat after the first message — and the
 * site and the chat share one status. A „no" or a „later" stops Netai writing
 * first, never the answer to what the person asked.
 */
const mockQuery = jest.fn();
jest.mock('../../db/postgres/client', () => ({
  __esModule: true,
  query: (...a: unknown[]) => mockQuery(...a),
}));

import { readFileSync } from 'fs';
import { join } from 'path';
import {
  ConsentSource,
  ConsentStatus,
  ConsentTextVersion,
  WhatsAppConsent,
  chatQuestionWaiting,
  chatShouldAsk,
  consentStatusOf,
  postponeWhatsappConsent,
  setWhatsappConsent,
  siteShouldAsk,
} from '../whatsappConsent.service';
import {
  CHAT_BUTTONS,
  CHAT_QUESTION,
  ConsentAnswer,
  closeChatQuestion,
  consentAnswerOf,
  isOnlyAGreeting,
  markChatAsked,
} from '../whatsappConsentAsk.service';

const USER = 4242;
const AT = '2026-12-30T10:00:00Z';

function row(over: Partial<WhatsAppConsent> = {}): WhatsAppConsent {
  return {
    opted_in: false,
    opted_in_at: null,
    opted_out_at: null,
    welcome_sent_at: null,
    whatsapp_only: false,
    postponed_at: null,
    chat_asked_at: null,
    chat_answered_at: null,
    ...over,
  };
}

beforeEach(() => mockQuery.mockReset());

describe('the one status', () => {
  it('reads yes, no, later and nothing yet', () => {
    expect(consentStatusOf(row({ opted_in: true }))).toBe(ConsentStatus.Granted);
    expect(consentStatusOf(row({ opted_out_at: AT }))).toBe(ConsentStatus.Declined);
    expect(consentStatusOf(row({ postponed_at: AT }))).toBe(ConsentStatus.Postponed);
    expect(consentStatusOf(row())).toBe(ConsentStatus.None);
  });

  it('the site asks only a person who has chosen nothing anywhere', () => {
    expect(siteShouldAsk(row())).toBe(true);
    expect(siteShouldAsk(row({ opted_in: true }))).toBe(false);
    expect(siteShouldAsk(row({ postponed_at: AT }))).toBe(false);
    expect(siteShouldAsk(row({ opted_out_at: AT }))).toBe(false);
  });

  it('the chat asks once, also a person who put it off on the site', () => {
    expect(chatShouldAsk(row())).toBe(true);
    expect(chatShouldAsk(row({ postponed_at: AT }))).toBe(true);
    expect(chatShouldAsk(row({ chat_asked_at: AT }))).toBe(false);
    expect(chatShouldAsk(row({ opted_in: true }))).toBe(false);
    expect(chatShouldAsk(row({ opted_out_at: AT }))).toBe(false);
  });

  it('a question is waiting until anything comes back to it', () => {
    expect(chatQuestionWaiting(row({ chat_asked_at: AT }))).toBe(true);
    expect(chatQuestionWaiting(row({ chat_asked_at: AT, chat_answered_at: AT }))).toBe(false);
    expect(chatQuestionWaiting(row({ chat_asked_at: AT, opted_out_at: AT }))).toBe(false);
    expect(chatQuestionWaiting(row())).toBe(false);
  });
});

describe('a choice is kept with its history', () => {
  it('a yes from the site keeps where, which wording, and a history line in one statement', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [row({ opted_in: true })] });
    await setWhatsappConsent(USER, true, ConsentSource.Site, ConsentTextVersion.Site);
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO whatsapp_consent_events');
    expect(params).toEqual([USER, true, 'site', 'site-2026-12-30', 'granted', 'declined']);
  });

  it('„later" is a choice of its own, kept with its history', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [row({ postponed_at: AT })] });
    await postponeWhatsappConsent(USER, ConsentSource.WhatsAppButton, ConsentTextVersion.Chat);
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('postponed_at = NOW()');
    expect(sql).toContain('INSERT INTO whatsapp_consent_events');
    expect(params).toEqual([USER, 'whatsapp_button', 'chat-2026-12-30', 'postponed']);
  });
});

describe('the chat question', () => {
  it('carries Lika’s words, how to take it back, and two buttons WhatsApp accepts', () => {
    expect(CHAT_QUESTION).toContain(
      'გინდა, WhatsApp-ში შენი პირადი ასისტენტი ვიყო და აქვე გამოგიგზავნო შენი დავალებების შედეგები და შეხსენებები?',
    );
    expect(CHAT_QUESTION).toContain('„გაჩერება"');
    expect(CHAT_BUTTONS).toEqual(['კი, თანახმა ვარ', 'მოგვიანებით']);
    expect(CHAT_BUTTONS.every((b) => b.length <= 20)).toBe(true);
  });

  it('a clear yes, a no and a later count; a yes inside another sentence does not', () => {
    expect(consentAnswerOf('კი, თანახმა ვარ')).toBe(ConsentAnswer.Yes);
    expect(consentAnswerOf('კი')).toBe(ConsentAnswer.Yes);
    expect(consentAnswerOf('თანახმა ვარ!')).toBe(ConsentAnswer.Yes);
    expect(consentAnswerOf('შეგიძლია')).toBe(ConsentAnswer.Yes);
    expect(consentAnswerOf('მოგვიანებით')).toBe(ConsentAnswer.Later);
    expect(consentAnswerOf('არა')).toBe(ConsentAnswer.No);
    expect(consentAnswerOf('კი, ბილეთი მიპოვე თბილისიდან')).toBe(ConsentAnswer.Other);
    expect(consentAnswerOf('რამდენი ღირს?')).toBe(ConsentAnswer.Other);
  });

  it('a first message that only greets carries no request', () => {
    expect(isOnlyAGreeting('გამარჯობა!')).toBe(true);
    expect(isOnlyAGreeting('hi Netai')).toBe(true);
    expect(isOnlyAGreeting('გამარჯობა, ექიმი მჭირდება')).toBe(false);
    expect(isOnlyAGreeting('')).toBe(false);
  });

  it('is asked once even when two messages arrive together', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ asked: true }] });
    await expect(markChatAsked(USER, 'ექიმი მჭირდება')).resolves.toBe(true);
    expect(mockQuery.mock.calls[0][0]).toContain('WHERE whatsapp_consent.chat_asked_at IS NULL');
    expect(mockQuery.mock.calls[0][1]).toEqual([USER, 'ექიმი მჭირდება', 'whatsapp_question']);
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await expect(markChatAsked(USER, 'მეორე')).resolves.toBe(false);
  });

  it('hands over the waiting message once', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ held_line: 'ექიმი მჭირდება' }] });
    await expect(closeChatQuestion(USER)).resolves.toBe('ექიმი მჭირდება');
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await expect(closeChatQuestion(USER)).resolves.toBeNull();
  });
});

/**
 * The site's side (source assertions, as for every route here: this repository
 * has no supertest). GET /profile/whatsapp says whether the site should ask;
 * PUT /profile/whatsapp/choice records the answer, behind the login, before the
 * chat opens.
 */
describe('the site’s question', () => {
  const routes = readFileSync(
    join(__dirname, '..', '..', 'api', 'routes', 'profile.routes.ts'),
    'utf8',
  );

  it('is offered by GET /profile/whatsapp', () => {
    expect(routes).toContain('status: consentStatusOf(consent),');
    expect(routes).toContain('site_should_ask: siteShouldAsk(consent),');
  });

  it('is answered through PUT /profile/whatsapp/choice, signed in, yes or later only', () => {
    const at = routes.indexOf("'/whatsapp/choice',");
    expect(at).toBeGreaterThan(0);
    const handler = routes.slice(at, at + 1400);
    expect(handler).toContain('authenticateJwt,');
    expect(handler).toContain("body('choice').isIn(SITE_CHOICES),");
    expect(handler).toContain('res.status(400)');
    expect(handler).toContain('ConsentSource.Site, ConsentTextVersion.Site');
    expect(routes).toContain(
      'const SITE_CHOICES: readonly string[] = [ConsentChoice.Granted, ConsentChoice.Postponed];',
    );
  });
});
