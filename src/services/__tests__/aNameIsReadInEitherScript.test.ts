import { askIsTheIntroduction, sentenceNames } from '../introInstruction';

/**
 * Misho, 30 Nov (thread 85933): earlier in the same WhatsApp conversation he had
 * asked to be introduced to Irakli; then „მიშო ჭოხონელიძესაც ჰკითხე აბა ფართის
 * ქირაობის თემაზე" — a question to a contact saved as „Misho Ally IT". The name
 * was looked for only in Latin, no sentence named him, and the question was
 * refused as an introduction six times.
 */
describe('a person named in the other script', () => {
  const lines = [
    'ირაკლი არჯევანიძესთან დამაკავშირე',
    'მიშო ჭოხონელიძესაც ჰკითხე აბა ფართის ქირაობის თემაზე',
  ];

  it('is found in a Georgian sentence by a Latin name, and the other way round', () => {
    expect(sentenceNames('მიშო ჭოხონელიძესაც ჰკითხე', 'misho')).toBe(true);
    expect(sentenceNames('ask Lika about it', 'ლიკ')).toBe(true);
    expect(sentenceNames('ირაკლი არჯევანიძესთან დამაკავშირე', 'misho')).toBe(false);
  });

  it('gets the question the owner asked, not the earlier introduction', () => {
    expect(askIsTheIntroduction(lines, 'Misho Ally IT')).toBe(false);
  });

  it('still makes the introduction the owner asked for', () => {
    expect(askIsTheIntroduction(lines, 'Irakli Arjevanidze')).toBe(true);
  });
});
