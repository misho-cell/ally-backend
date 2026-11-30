import { readFileSync } from 'fs';
import { join } from 'path';
import { chatTextForWhatsapp } from '../whatsappLinks';
import { whatsappNotice } from '../notification.service';

/**
 * Misho, 30 Nov: „ჩვენი საიტი მხოლოდ გადახდისთვის მინდა რომ იყოს და არასდროს
 * აღარ გაუგზავნო ლინკი საიტზე გადასვლის. პასუხი ყოველთვის იქ გააგზავნე
 * საიდანაც გწერენ." His introduction was answered and WhatsApp got „an answer
 * came, open Netai" and a link; the answer, the number with it, stayed in the app.
 */
describe('an answer in WhatsApp', () => {
  const NUMBER = '+995500000001';
  const APP_TEXT =
    `ნინომ თანხმობა გამოთქვა. ეს არის ნომერი: [${NUMBER}](tel:${NUMBER}) ` +
    `[WhatsApp](https://wa.me/995500000001).`;

  it('writes a phone link as its number and drops the wa.me copy of it', () => {
    expect(chatTextForWhatsapp(APP_TEXT)).toBe(
      `ნინომ თანხმობა გამოთქვა. ეს არის ნომერი: ${NUMBER}.`,
    );
  });

  it('keeps only the words of any other link, and bold the WhatsApp way', () => {
    expect(chatTextForWhatsapp('**ნახე** [აქ](https://www.netai.guru/chat/1)')).toBe('*ნახე* აქ');
  });

  it('is what WhatsApp is sent in place of the notice', () => {
    const notice = { title: 'Netai — პასუხი', body: 'გახსენი', url: '/chat/7' };
    expect(whatsappNotice(notice, 'პასუხი თვითონ')).toEqual({
      title: '',
      body: 'პასუხი თვითონ',
      url: '/chat/7',
    });
  });

  it('falls back to the notice when there is no answer text', () => {
    const notice = { title: 't', body: 'b', url: '/chat/7' };
    expect(whatsappNotice(notice, '  ')).toBe(notice);
    expect(whatsappNotice(notice, undefined)).toBe(notice);
  });

  it('is given by both places an introduction answer reaches its asker', () => {
    const read = (file: string): string => readFileSync(join(__dirname, '..', file), 'utf8');
    expect(read('introduction.service.ts')).toContain('whatsappText: chatTextForWhatsapp(answer)');
    expect(read('introRedelivery.service.ts')).toContain(
      'whatsappText: chatTextForWhatsapp(requesterLine)',
    );
  });
});
