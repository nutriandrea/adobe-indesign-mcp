import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';
import { fileURLToPath } from 'url';

/**
 * A ratchet on DOM members that are known not to exist in InDesign's scripting
 * object model. Each entry names the bug that proved it absent. The unit suite
 * cannot see this (it pins the shape of generated code, not whether a member
 * exists), so the check is a source scan.
 *
 * A file listed in `allowedIn` still has the bad member: it is a known open bug,
 * and the list may only shrink as those bugs are fixed. Any other file that
 * starts using the member fails here, which stops the same mistake from being
 * reintroduced in a new tool.
 *
 * This is not a full object-model audit. That needs a member list dumped from a
 * live InDesign (see issue #55).
 */

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));

interface AbsentMember {
  /** Regex source matched against each non-comment source line */
  pattern: RegExp;
  label: string;
  /** Issue that proved the member absent */
  issue: number;
  /** Files (relative to repo root) that still contain it; shrink this list as bugs are fixed */
  allowedIn: string[];
}

const ABSENT: AbsentMember[] = [
  {
    pattern: /\bimageLink\b/,
    label: 'imageLink (use itemLink)',
    issue: 47,
    allowedIn: [],
  },
  {
    pattern: /\bJPEG_FORMAT\b/,
    label: 'ExportFormat.JPEG_FORMAT (use ExportFormat.JPG)',
    issue: 50,
    allowedIn: ['src/handlers/PreviewHandler.ts'],
  },
  {
    pattern: /\bfonts\[i\]\.fontStyle\b/,
    label: 'Font.fontStyle (use fontStyleName)',
    issue: 50,
    allowedIn: ['src/handlers/FontHandler.ts', 'src/handlers/ExportHandler.ts'],
  },
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return name.endsWith('.ts') ? [full] : [];
  });
}

function hits(member: AbsentMember): string[] {
  const found = new Set<string>();
  for (const file of sourceFiles(join(root, 'src'))) {
    const rel = relative(root, file).split('\\').join('/');
    const lines = readFileSync(file, 'utf8').split('\n');
    for (const line of lines) {
      if (line.trimStart().startsWith('//')) continue;
      if (member.pattern.test(line)) {
        found.add(rel);
        break;
      }
    }
  }
  return [...found].sort();
}

describe('DOM members known to be absent from InDesign', () => {
  for (const member of ABSENT) {
    it(`${member.label} is not used outside the known open bugs (#${member.issue})`, () => {
      const used = hits(member);
      const unexpected = used.filter((file) => !member.allowedIn.includes(file));
      expect(unexpected, `new use of ${member.label}`).toEqual([]);
    });

    it(`${member.label}: allowedIn only lists files that still use it`, () => {
      // A stale entry means a bug was fixed and the list should shrink.
      const used = hits(member);
      const stale = member.allowedIn.filter((file) => !used.includes(file));
      expect(stale, `remove these from allowedIn for ${member.label}`).toEqual([]);
    });
  }
});
