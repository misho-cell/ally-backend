/**
 * Lika's task, 30 Dec: in the chat, a person who has not chosen WhatsApp is
 * asked once after their first message, instead of „I can't answer here". The
 * message waits with the question and goes on once they answer — a yes, a
 * later or a no — so they never type it twice and are never left unanswered.
 */
const mockQuery = jest.fn();
const mockConsentOf = jest.fn();
const mockSetConsent = jest.fn();
const mockPostpone = jest.fn();
const mockMarkAsked = jest.fn();
const mockClose = jest.fn();
const mockReply = jest.fn();
const mockContactsAsk = jest.fn();
const mockFetch = jest.fn();

jest.mock('../../db/postgres/client', () => ({
  __esModule: true,
  query: (...a: unknown[]) => mockQuery(...a),
}));
jest.mock('../whatsappConsent.service', () => ({
  ...jest.requireActual('../whatsappConsent.service'),
  whatsappConsentOf: (...a: unknown[]) => mockConsentOf(...a),
  setWhatsappConsent: (...a: unknown[]) => mockSetConsent(...a),
  postponeWhatsappConsent: (...a: unknown[]) => mockPostpone(...a),
}));
jest.mock('../whatsappConsentAsk.service', () => ({
  ...jest.requireActual('../whatsappConsentAsk.service'),
  markChatAsked: (...a: unknown[]) => mockMarkAsked(...a),
  closeChatQuestion: (...a: unknown[]) => mockClose(...a),
}));
jest.mock('../whatsappChannel.service', () => ({
  WHATSAPP_DEVICE: 'whatsapp',
  WhatsAppDirection: { In: 'in', Out: 'out' },
  WhatsAppKind: { Text: 'text', Reply: 'reply' },
  recordWhatsappMessage: jest.fn().mockResolvedValue(true),
  replyInWhatsapp: (...a: unknown[]) => mockReply(...a),
  threadOfOurMessage: jest.fn().mockResolvedValue(null),
  lastThreadWeWroteAbout: jest.fn().mockResolvedValue(7),
  whatsappChannelOn: jest.fn().mockResolvedValue(true),
}));
jest.mock('../whatsappContactsAsk.service', () => ({
  askForContactsOnce: (...a: unknown[]) => mockContactsAsk(...a),
}));
jest.mock('../threads.service', () => ({ getOrCreateDefaultThread: jest.fn() }));
jest.mock('../whatsappReplies.service', () => ({
  choiceByNumber: (_u: number, text: string) => text,
  forgetOwedWhatsappReply: jest.fn(),
  oweWhatsappReply: jest.fn(),
}));
jest.mock('../whatsappVoice.service', () => ({ heardLine: jest.fn(), voiceNoteText: jest.fn() }));
jest.mock('../whatsappRouting.service', () => ({
  RouteKind: { Stay: 'stay', Ask: 'ask' },
  newConversationFor: jest.fn(),
  questionThreadForLine: jest.fn().mockResolvedValue(null),
  routeLine: jest.fn().mockResolvedValue({ kind: 'stay', threadId: 7 }),
}));
jest.mock('../whatsappWhichGoal', () => ({
  WhichAnswer: {},
  askWhichGoal: jest.fn(),
  takeHeldLine: jest.fn().mockReturnValue(null),
}));
jest.mock('../whatsappTyping.service', () => ({ keepTyping: jest.fn() }));
jest.mock('../whatsappSeen.service', () => ({
  recordReadReceipts: jest.fn(),
  seenInWhatsapp: jest.fn(),
}));

import { WhatsAppConsent } from '../whatsappConsent.service';
import { CHAT_BUTTONS, CHAT_QUESTION, READY_LINE } from '../whatsappConsentAsk.service';
import { InboundMessage, handleInboundMessage } from '../whatsappInbound.service';

const USER = 4242;
const PHONE = '995500000000';
const AT = '2026-12-30T10:00:00Z';
const NEVER: WhatsAppConsent = {
  opted_in: false,
  opted_in_at: null,
  opted_out_at: null,
  welcome_sent_at: null,
  whatsapp_only: false,
  postponed_at: null,
  chat_asked_at: null,
  chat_answered_at: null,
};
const WAITING: WhatsAppConsent = { ...NEVER, chat_asked_at: AT };

function message(text: string, tapped = false): InboundMessage {
  return { from: PHONE, wamid: `w-${text}`, text, replyTo: null, voiceId: null, tapped };
}

/** The lines posted into the conversation, as the person. */
function posted(): string[] {
  return mockFetch.mock.calls.map(
    (c) => (JSON.parse(String((c[1] as RequestInit).body)) as { message: string }).message,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockResolvedValue({ rows: [{ user_id: USER }] });
  mockFetch.mockResolvedValue({ status: 202, json: async () => ({}) });
  global.fetch = mockFetch as unknown as typeof fetch;
});

describe('the first message from someone who has not chosen', () => {
  it('is kept and answered with the question and its two buttons, not posted yet', async () => {
    mockConsentOf.mockResolvedValue(NEVER);
    mockMarkAsked.mockResolvedValue(true);

    await handleInboundMessage(message('ექიმი მჭირდება'));

    expect(mockMarkAsked).toHaveBeenCalledWith(USER, 'ექიმი მჭირდება');
    expect(mockReply).toHaveBeenCalledWith(USER, PHONE, CHAT_QUESTION, null, CHAT_BUTTONS);
    expect(posted()).toEqual([]);
  });

  it('goes straight on for a person who already said yes', async () => {
    mockConsentOf.mockResolvedValue({ ...NEVER, opted_in: true, chat_asked_at: AT });

    await handleInboundMessage(message('ექიმი მჭირდება'));

    expect(mockMarkAsked).not.toHaveBeenCalled();
    expect(posted()).toEqual(['ექიმი მჭირდება']);
  });

  it('is not asked again of someone who said no, and is still answered', async () => {
    mockConsentOf.mockResolvedValue({ ...NEVER, opted_out_at: AT, chat_asked_at: AT });

    await handleInboundMessage(message('ექიმი მჭირდება'));

    expect(mockReply).not.toHaveBeenCalledWith(USER, PHONE, CHAT_QUESTION, null, CHAT_BUTTONS);
    expect(posted()).toEqual(['ექიმი მჭირდება']);
  });
});

describe('the reply to the question', () => {
  beforeEach(() => mockConsentOf.mockResolvedValue(WAITING));

  it('a tapped yes records the consent and the waiting request goes on, once', async () => {
    mockClose.mockResolvedValue('ექიმი მჭირდება');

    await handleInboundMessage(message('კი, თანახმა ვარ', true));

    expect(mockSetConsent).toHaveBeenCalledWith(USER, true, 'whatsapp_button', 'chat-2026-12-30');
    expect(posted()).toEqual(['ექიმი მჭირდება']);
  });

  it('a typed yes after only a greeting says it is ready', async () => {
    mockClose.mockResolvedValue('გამარჯობა');

    await handleInboundMessage(message('შეგიძლია'));

    expect(mockSetConsent).toHaveBeenCalledWith(USER, true, 'whatsapp_text', 'chat-2026-12-30');
    expect(mockReply).toHaveBeenCalledWith(USER, PHONE, READY_LINE, null);
    expect(posted()).toEqual([]);
  });

  it('„later" is kept and the request is still answered', async () => {
    mockClose.mockResolvedValue('ექიმი მჭირდება');

    await handleInboundMessage(message('მოგვიანებით', true));

    expect(mockPostpone).toHaveBeenCalledWith(USER, 'whatsapp_button', 'chat-2026-12-30');
    expect(mockSetConsent).not.toHaveBeenCalled();
    expect(posted()).toEqual(['ექიმი მჭირდება']);
  });

  it('another message is no consent: both go on together, and nothing is recorded', async () => {
    mockClose.mockResolvedValue('ექიმი მჭირდება');

    await handleInboundMessage(message('კი, კარდიოლოგი'));

    expect(mockSetConsent).not.toHaveBeenCalled();
    expect(mockPostpone).not.toHaveBeenCalled();
    expect(posted()).toEqual(['ექიმი მჭირდება\n\nკი, კარდიოლოგი']);
  });
});
