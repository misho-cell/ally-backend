import { markdownBoldToWhatsapp } from './whatsappBold';

/**
 * Misho, 30 Nov: an introduction's answer reaches WhatsApp as the answer itself,
 * and the app's message carries Markdown links WhatsApp shows as raw brackets:
 * `[+995…](tel:+995…) [WhatsApp](https://wa.me/995…)`. In WhatsApp a written
 * number is already a link that calls or opens a chat, so a phone link becomes
 * its number, a wa.me link (the same number again) goes, and a link to
 * Netai's own site keeps only its words: no address to the site is written out.
 */
const MARKDOWN_LINK_RE = /\[([^\]\n]*)\]\(([^)\s]+)\)/gu;
const WA_ME_PREFIX = 'https://wa.me/';
const TEL_PREFIX = 'tel:';
/** A space left before punctuation where a removed link stood. */
const SPACE_BEFORE_PUNCTUATION_RE = /[ \t]+([.,;:!?])/gu;

/**
 * Giorgi, 3 Dec: asked for designers' portfolios, a WhatsApp member must get the
 * pages themselves. Misho's „no link to the site" is about Netai's own pages; a
 * page elsewhere keeps its address after its words, which WhatsApp makes a link.
 */
const OWN_SITE_RE = /^https?:\/\/(?:[\w-]+\.)*netai\.guru(?:[/?#]|$)/iu;
const WEB_PAGE_RE = /^https?:\/\//iu;

function linkAsWhatsappText(label: string, target: string): string {
  if (target.startsWith(WA_ME_PREFIX)) return '';
  if (target.startsWith(TEL_PREFIX)) return target.slice(TEL_PREFIX.length);
  if (WEB_PAGE_RE.test(target) && !OWN_SITE_RE.test(target)) {
    return label.trim() === '' || label.trim() === target ? target : `${label}: ${target}`;
  }
  return label;
}

/** Pure: a message written for the app, as WhatsApp should read it. */
export function chatTextForWhatsapp(text: string): string {
  const unlinked = text.replace(MARKDOWN_LINK_RE, (_m, label: string, target: string) =>
    linkAsWhatsappText(label, target),
  );
  return markdownBoldToWhatsapp(unlinked.replace(SPACE_BEFORE_PUNCTUATION_RE, '$1')).trim();
}
