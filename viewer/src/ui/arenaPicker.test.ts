import { describe, expect, it } from 'vitest';

import type { ArenaIndex } from '../bundle/types';
import { chooseEntry, pickerEntries } from './arenaPicker';

const INDEX: ArenaIndex = {
  arenas: [
    { name: 'newport', title: 'Newport', path: 'newport', preview: 'newport/preview.png' },
    { name: 'long-beach', title: 'Long Beach', path: 'long-beach' },
  ],
};

describe('chooseEntry', () => {
  it('defaults to the first arena in the index', () => {
    expect(chooseEntry(INDEX, null).name).toBe('newport');
  });

  it('finds a named arena', () => {
    expect(chooseEntry(INDEX, 'long-beach').title).toBe('Long Beach');
  });

  it('loads an unlisted development arena by path', () => {
    expect(chooseEntry(INDEX, '_synthetic')).toEqual({
      name: '_synthetic',
      title: '_synthetic',
      path: '_synthetic',
      preview: '_synthetic/preview.png',
    });
  });

  it('rejects names that could escape the arenas directory', () => {
    expect(() => chooseEntry(INDEX, '../secret')).toThrow(/invalid arena name/);
    expect(() => chooseEntry(INDEX, 'a/b')).toThrow(/invalid arena name/);
  });

  it('fails clearly when the index is empty', () => {
    expect(() => chooseEntry({ arenas: [] }, null)).toThrow(/no arenas/);
  });
});

describe('pickerEntries', () => {
  it('lists the index', () => {
    expect(pickerEntries(INDEX, chooseEntry(INDEX, 'newport'))).toBe(INDEX.arenas);
  });

  it('adds the current arena when it is not listed', () => {
    const dev = chooseEntry(INDEX, '_synthetic');
    expect(pickerEntries(INDEX, dev).map((a) => a.name)).toEqual([
      'newport',
      'long-beach',
      '_synthetic',
    ]);
  });
});
