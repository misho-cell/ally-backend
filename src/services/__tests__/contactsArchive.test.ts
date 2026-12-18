import JSZip from 'jszip';
import { NotAnArchiveError, vcfFromArchive } from '../contactsArchive.service';

const LIMIT = 1_000;

async function zipOf(files: Readonly<Record<string, string>>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, text] of Object.entries(files)) zip.file(name, text);
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Lika, 18 Dec: the iPhone Shortcut's "Make Archive" of every contact. */
describe('vcfFromArchive', () => {
  it('joins the .vcf entries, whatever their case, and skips the rest', async () => {
    const zip = await zipOf({ 'a.vcf': 'CARD A\n', 'B.VCF': 'CARD B', 'x.txt': 'no' });

    expect(await vcfFromArchive(zip, LIMIT)).toBe('CARD A\nCARD B');
  });

  it('gives empty text for a zip with no .vcf', async () => {
    expect(await vcfFromArchive(await zipOf({ 'x.txt': 'no' }), LIMIT)).toBe('');
  });

  it('refuses bytes that are not a zip', async () => {
    await expect(vcfFromArchive(Buffer.from('plain'), LIMIT)).rejects.toThrow(NotAnArchiveError);
  });

  it('refuses an archive whose text passes the limit', async () => {
    const zip = await zipOf({ 'a.vcf': 'x'.repeat(LIMIT + 1) });

    await expect(vcfFromArchive(zip, LIMIT)).rejects.toThrow(NotAnArchiveError);
  });
});
