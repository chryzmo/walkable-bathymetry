import type { ArenaIndex, IndexEntry } from '../bundle/types';

const ARENA_NAME = /^[A-Za-z0-9_-]+$/;

/**
 * The arena to load for ``?arena=<name>``: the index entry with that name, or
 * a bare entry for development arenas (names starting with _), which the index
 * leaves out.  A bare entry guesses the usual preview path; the minimap hides
 * itself if there is none.  Without a name, the first arena in the index.
 */
export function chooseEntry(index: ArenaIndex, wanted: string | null): IndexEntry {
  if (wanted !== null) {
    if (!ARENA_NAME.test(wanted)) throw new Error(`invalid arena name: ${wanted}`);
    return (
      index.arenas.find((a) => a.name === wanted) ?? {
        name: wanted,
        title: wanted,
        path: wanted,
        preview: `${wanted}/preview.png`,
      }
    );
  }
  const first = index.arenas[0];
  if (!first) throw new Error('no arenas listed in arenas/index.json');
  return first;
}

/** The picker's options: the index, plus the current arena if it isn't listed. */
export function pickerEntries(index: ArenaIndex, current: IndexEntry): IndexEntry[] {
  const listed = index.arenas.some((a) => a.name === current.name);
  return listed ? index.arenas : [...index.arenas, current];
}

/** A dropdown of arenas.  Choosing one reloads the page with ``?arena=<name>``. */
export function mountArenaPicker(root: HTMLElement, index: ArenaIndex, current: IndexEntry): void {
  const label = document.createElement('label');
  label.htmlFor = 'arena-select';
  label.textContent = 'Arena';
  const select = document.createElement('select');
  select.id = 'arena-select';
  for (const entry of pickerEntries(index, current)) {
    // Titles come from bundles, so they go in as text, never as markup.
    const option = document.createElement('option');
    option.value = entry.name;
    option.textContent = entry.title;
    option.selected = entry.name === current.name;
    select.append(option);
  }
  select.addEventListener('change', () => {
    const params = new URLSearchParams(location.search);
    params.set('arena', select.value);
    params.delete('view');
    location.search = params.toString();
  });
  root.prepend(label, select);
}
