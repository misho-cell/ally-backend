const mockFetch = jest.fn();
jest.mock('../tools/ownContactByNumber', () => ({
  fetchOthersLabels: (...a: unknown[]) => mockFetch(...a),
}));

import { LabelKind, NetworkLabel } from '../tools/networkNames';
import { fullerName, withFullerNames } from '../tools/fullerNames';

const alias = (saverId: string, label: string): NetworkLabel => ({
  saverId,
  label,
  kind: LabelKind.Alias,
});

/**
 * Misho, 2 Dec: an answer named a contact's contact „თამარი" alone, from the
 * label the bridge saved her under; „the surname must be written too". Other
 * members saved the same number with her surname.
 */
describe('a contact’s contact known by a first name gets the surname the network knows', () => {
  const PHONE = '+995500000001';
  const labels = [
    alias('1', 'ნინო გელაშვილი'),
    alias('2', 'ნინი გელაშვილი'),
    alias('3', 'Nino Notari'),
  ];

  it('gives the fuller name with the same first name, said by enough members', () => {
    expect(fullerName('ნინო', labels)).toBe('ნინო გელაშვილი');
  });

  it('reads the nominative ending as the same first name', () => {
    expect(fullerName('დავითი', [alias('1', 'დავით ბერიძე'), alias('2', 'დათო ბერიძე')])).toBe(
      'დავით ბერიძე',
    );
  });

  it('never takes a surname one member alone wrote, another first name, or a full name already shown', () => {
    expect(fullerName('ნინო', [alias('1', 'ნინო გელაშვილი')])).toBeNull();
    expect(fullerName('ნინო', [alias('1', 'მაკა ბერიძე'), alias('2', 'მაკა ბერიძე')])).toBeNull();
    expect(fullerName('ნინო ბერიძე', labels)).toBeNull();
  });

  it('changes only a non-member’s lone first name, and keeps the rows when labels cannot be read', async () => {
    mockFetch.mockResolvedValueOnce(new Map([[PHONE, labels]]));
    const rows = [
      { name: 'ნინო', phone: PHONE, is_member: false },
      { name: 'ნინო', phone: '+995500000002', is_member: true },
      { name: null, phone: '+995500000003', is_member: false },
    ];
    const named = await withFullerNames('7', rows);
    expect(named.map((r) => r.name)).toEqual(['ნინო გელაშვილი', 'ნინო', null]);
    expect(mockFetch).toHaveBeenCalledWith('7', [PHONE]);

    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockFetch.mockRejectedValueOnce(new Error('timeout'));
    expect(await withFullerNames('7', rows)).toEqual(rows);
  });
});
