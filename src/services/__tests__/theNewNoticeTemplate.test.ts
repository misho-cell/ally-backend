import { readFileSync } from 'fs';
import { join } from 'path';
import { NOTIFY_TEMPLATE_V2, notifyTemplate } from '../whatsappChannel.service';
import { repliedHere, withoutReplyHere } from '../whatsappReplyHere';

/** Misho, 30 Nov: the notice template without „open Netai", approved by Meta the same day. */
describe('the notice template', () => {
  it('is netai_notify_v2 unless a host variable names another', () => {
    delete process.env.WHATSAPP_NOTIFY_TEMPLATE;
    expect(notifyTemplate()).toBe(NOTIFY_TEMPLATE_V2);
  });

  it('carries the notice without its own „answer right here", which the template says', () => {
    const notice = repliedHere('ლიკას შენი გაცნობა უნდა. გახსენი Netai.');
    expect(withoutReplyHere(notice)).toBe('ლიკას შენი გაცნობა უნდა.');
    expect(withoutReplyHere(repliedHere('An answer came. Open Netai.'))).toBe('An answer came.');
    expect(withoutReplyHere('Nothing at the end.')).toBe('Nothing at the end.');
    const channel = readFileSync(join(__dirname, '..', 'whatsappChannel.service.ts'), 'utf8');
    expect(channel).toContain('[withoutReplyHere(text)]');
  });
});
