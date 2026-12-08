import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { ComScriptExecutor } from '../../src/bridge/ComScriptExecutor.js';

// Regression coverage for #51: on Japanese Windows (code page 932) every
// non-ASCII character used to be corrupted in both directions. The fix is in
// the VBScript bridge, which cannot run here (no Windows, no InDesign), so these
// tests pin the Node side of the contract with a fake cscript process:
//   - the .jsx is written as UTF-8, so the VBScript must read it as UTF-8;
//   - every result and error line arrives as ASCII, with \uXXXX escapes for
//     characters above U+007F, and the executor must decode them back.
// Characters in the list are the CP932 trail-byte cases from the report (0x5C
// inside 表, ソ and 能), plus full-width and emoji-free Japanese text.

const mockSpawn = vi.hoisted(() => vi.fn());
const mockWriteFileSync = vi.hoisted(() => vi.fn());

vi.mock('child_process', () => ({ spawn: mockSpawn }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, writeFileSync: mockWriteFileSync, unlinkSync: vi.fn() };
});

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(), end: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
  pid = 4243;
  exitCode: number | null = null;
}

/** The escape the VBScript applies: \uXXXX per UTF-16 code unit above U+007F. */
function escapeNonAscii(text: string): string {
  return [...text]
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code > 0x7f ? '\\u' + code.toString(16).toUpperCase().padStart(4, '0') : ch;
    })
    .join('');
}

const JAPANESE = '表 ソ 能 十 日本語のテスト：ソフト能力十分。はさみ①㈱髙﨑';

describe('Japanese text through the Windows COM bridge (#51)', () => {
  let child: FakeChild;
  let executor: ComScriptExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    child = new FakeChild();
    mockSpawn.mockReturnValue(child);
    executor = new ComScriptExecutor(1000);
  });

  afterEach(async () => {
    await executor.stop();
  });

  it('writes the generated .jsx as UTF-8 so the VBScript must read it as UTF-8', async () => {
    const p = executor.execute(`app.activeDocument.name = "${JAPANESE}";`);
    child.stdout.emit('data', Buffer.from('""\n'));
    await p;

    const [, content, encoding] = mockWriteFileSync.mock.calls.at(-1) as [string, string, string];
    expect(encoding).toBe('utf-8');
    expect(content).toContain(JAPANESE);
  });

  it('decodes a Japanese error message that arrives as \\u escapes', async () => {
    const p = executor.execute('throw new Error("x");');
    const message = 'ドキュメントが見つかりません: 表-1.indd';
    child.stdout.emit('data', Buffer.from(`ERROR: ${escapeNonAscii(message)}\n`));

    await expect(p).rejects.toThrow(message);
  });

  it('returns a Japanese result as the JSON string the VBScript escaped', async () => {
    const p = executor.execute('JSON.stringify({ name: "x" });');
    const json = JSON.stringify({ name: JAPANESE, page: 1 });
    child.stdout.emit('data', Buffer.from(`${escapeNonAscii(json)}\n`));

    const res = await p;
    expect(res.result).toBe(escapeNonAscii(json));
    // The result is ASCII-only on the wire and parses back to the original text.
    expect(/^[\x00-\x7f]*$/.test(res.result as string)).toBe(true);
    expect(JSON.parse(res.result as string).name).toBe(JAPANESE);
  });

  it('keeps the trail-byte characters 表 and ソ intact in a path-like result', async () => {
    const p = executor.execute('"x";');
    child.stdout.emit('data', Buffer.from(`${escapeNonAscii('/Users/x/表ソ.indd')}\n`));

    const res = await p;
    expect(JSON.parse(`"${res.result}"`)).toBe('/Users/x/表ソ.indd');
  });
});
