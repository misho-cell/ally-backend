import { readFileSync } from 'fs';
import { join } from 'path';

/** Giorgi, 30 Nov: 29 narrow searches and no name; the plain question in Google found it. */
describe('the first web search', () => {
  it('is the plain question, before any operator or guessed fact', () => {
    const chat = readFileSync(join(__dirname, '..', 'chat.service.ts'), 'utf8');
    const tool = chat.slice(
      chat.indexOf("name: 'web_search',"),
      chat.indexOf("name: 'web_search',") + 2500,
    );
    expect(tool).toContain(
      'The FIRST search is the plain question as a person would type it into Google',
    );
    expect(tool).toContain('no site:, no quotes, no OR, no minus signs');
  });
});
