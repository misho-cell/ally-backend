import { markdownBoldToWhatsapp } from './whatsappBold';

/**
 * Misho, 30 Nov: an introduction's answer reaches WhatsApp as the answer itself,
 * and the app's message carries Markdown links WhatsApp shows as raw brackets:
 * `[+995…](tel:+995…) [WhatsApp](https://wa.me/995…)`. In WhatsApp a written
 * number is already a link that calls or opens a chat, so a phone link becomes
 * its number, a wa.me link (the same number again) goes, and any other link
 * keeps only its words: no address to the site is ever written out.
 */
const MARKDOWN_LINK_RE = /\[([^\]\n]*)\]\(([^)\s]+)\)/gu;
const WA_ME_PREFIX = 'https://wa.me/';
const TEL_PREFIX = 'tel:';
/** A space left before punctuation where a removed link stood. */
const SPACE_BEFORE_PUNCTUATION_RE = /[ \t]+([.,;:!?])/gu;

function linkAsWhatsappText(label: string, target: string): string {
  if (target.startsWith(WA_ME_PREFIX)) return '';
  if (target.startsWith(TEL_PREFIX)) return target.slice(TEL_PREFIX.length);
  return label;
}

/** Pure: a message written for the app, as WhatsApp should read it. */
export function chatTextForWhatsapp(text: string): string {
  const unlinked = text.replace(MARKDOWN_LINK_RE, (_m, label: string, target: string) =>
    linkAsWhatsappText(label, target),
  );
  return markdownBoldToWhatsapp(unlinked.replace(SPACE_BEFORE_PUNCTUATION_RE, '$1')).trim();
}
