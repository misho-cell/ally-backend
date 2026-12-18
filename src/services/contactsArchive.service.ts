import JSZip from 'jszip';

/**
 * Lika, 18 Dec: an iPhone Shortcut cannot turn the whole address book into one
 * vCard file: "Set Name" on many contacts asks the member to pick ONE. "Make
 * Archive" takes them all without asking and writes each contact as its own
 * .vcf inside a zip. This reads that zip back into one vCard text.
 */
const VCF_ENTRY = /\.vcf$/iu;
const MAX_ENTRIES = 20_000;

export class NotAnArchiveError extends Error {}

/** The .vcf entries of a zip, joined into one vCard text ('' when it holds none). */
export async function vcfFromArchive(archive: Buffer, maxChars: number): Promise<string> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(archive);
  } catch (err) {
    throw new NotAnArchiveError((err as Error).message);
  }
  const entries = Object.values(zip.files).filter(
    (entry) => !entry.dir && VCF_ENTRY.test(entry.name),
  );
  if (entries.length > MAX_ENTRIES) throw new NotAnArchiveError('too many entries');
  const parts: string[] = [];
  let total = 0;
  for (const entry of entries) {
    const text = await entry.async('string');
    total += text.length;
    if (total > maxChars) throw new NotAnArchiveError('archive too large');
    parts.push(text.trim());
  }
  return parts.join('\n');
}
