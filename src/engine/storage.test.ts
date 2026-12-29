import { afterEach, describe, expect, it } from 'vitest';
import {
  DAILY_KEY,
  LOG_KEY,
  MAX_LOG,
  appendLog,
  blankProgress,
  clearDailyProgress,
  loadDailyProgress,
  loadLog,
  parseDraft,
  saveDailyProgress,
  type LogEntry,
} from './storage';
import { DRAFT_KEY, buildAuthorizeUrl, cleanDraft, clearDraft, loadDraft, saveDraft, type EntryDraft } from './oauth';
import { freeSitting } from './trials';

class MemoryStore implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function entry(index: number, kind: LogEntry['kind'] = 'daily'): LogEntry {
  return {
    kind,
    seed: `seed-${index}`,
    dayKey: '2026-12-23',
    playerName: 'Ada',
    playerScores: [8, 7, 6, 9, 5],
    total: 35,
    rank: 2,
    finishedAt: `2026-12-23T18:0${index}:00.000Z`,
  };
}

describe('daily progress', () => {
  it('starts blank for a new day', () => {
    const store = new MemoryStore();
    const progress = loadDailyProgress('2026-12-23', store);
    expect(progress).toEqual(blankProgress('2026-12-23'));
    expect(progress.playerScores.every((s) => s === null)).toBe(true);
  });

  it('round-trips progress for the same day', () => {
    const store = new MemoryStore();
    const progress = {
      dayKey: '2026-12-23',
      round: 2,
      playerScores: [8, 6.5, null, null, null],
      verdicts: [
        { score: 8, verdict: 'Bramble approves', why: 'Good.', oneTip: 'Keep it.' },
        { score: 6.5, verdict: 'Needs mustard', why: 'Fine.', oneTip: 'Bolder.' },
        null,
        null,
        null,
      ],
      entries: ['First line', 'Caption', 'Current draft', '', ''],
    };
    saveDailyProgress(progress, store);
    expect(loadDailyProgress('2026-12-23', store)).toEqual(progress);
  });

  it('ignores a saved board from another day', () => {
    const store = new MemoryStore();
    saveDailyProgress({ ...blankProgress('2026-12-22'), round: 3 }, store);
    expect(loadDailyProgress('2026-12-23', store)).toEqual(blankProgress('2026-12-23'));
  });

  it('repairs corrupted saved data instead of throwing', () => {
    const store = new MemoryStore();
    store.setItem(DAILY_KEY, '{"dayKey":"2026-12-23","round":99,"playerScores":["x",4],"verdicts":[{"score":3}],"entries":[7,"ok"]}');
    const progress = loadDailyProgress('2026-12-23', store);
    expect(progress.round).toBe(0);
    expect(progress.playerScores).toEqual([null, 4, null, null, null]);
    expect(progress.verdicts).toEqual([null, null, null, null, null]);
    expect(progress.entries).toEqual(['', 'ok', '', '', '']);

    store.setItem(DAILY_KEY, 'not json');
    expect(loadDailyProgress('2026-12-23', store)).toEqual(blankProgress('2026-12-23'));
  });

  it('clears the saved board', () => {
    const store = new MemoryStore();
    saveDailyProgress({ ...blankProgress('2026-12-23'), round: 1 }, store);
    clearDailyProgress(store);
    expect(store.getItem(DAILY_KEY)).toBeNull();
  });

  it('works when storage is unavailable', () => {
    expect(loadDailyProgress('2026-12-23', null)).toEqual(blankProgress('2026-12-23'));
    expect(() => saveDailyProgress(blankProgress('2026-12-23'), null)).not.toThrow();
    expect(() => clearDailyProgress(null)).not.toThrow();
  });
});

describe('visitors book log', () => {
  it('adds newest first and caps the list', () => {
    const store = new MemoryStore();
    for (let i = 0; i < MAX_LOG + 3; i += 1) appendLog(entry(i), store);
    const log = loadLog(store);
    expect(log.length).toBe(MAX_LOG);
    expect(log[0].seed).toBe(`seed-${MAX_LOG + 2}`);
    expect(log[log.length - 1].seed).toBe('seed-3');
  });

  it('drops malformed rows', () => {
    const store = new MemoryStore();
    store.setItem(LOG_KEY, JSON.stringify([entry(1), { kind: 'nope' }, null, 'x', { ...entry(2), total: 'big' }]));
    const log = loadLog(store);
    expect(log.length).toBe(1);
    expect(log[0].seed).toBe('seed-1');
  });

  it('returns an empty list on broken JSON or missing storage', () => {
    const store = new MemoryStore();
    store.setItem(LOG_KEY, '{oops');
    expect(loadLog(store)).toEqual([]);
    expect(loadLog(null)).toEqual([]);
  });
});

describe('draft parsing', () => {
  it('parses a saved draft and survives junk', () => {
    expect(parseDraft<{ text: string }>(JSON.stringify({ text: 'hello' }))).toEqual({ text: 'hello' });
    expect(parseDraft(null)).toBeNull();
    expect(parseDraft('nope')).toBeNull();
  });
});

function fakeSessionWindow(): MemoryStore {
  const store = new MemoryStore();
  (globalThis as unknown as { window?: unknown }).window = { sessionStorage: store };
  return store;
}

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

const PNG_SAMPLE = `data:image/png;base64,${'A'.repeat(240)}`;

function doodleDraft(overrides: Partial<EntryDraft> = {}): EntryDraft {
  return {
    text: 'It has been on since Tuesday.',
    round: 1,
    dayKey: '2026-12-29',
    trialId: 'doodle-1',
    trialMode: 'doodle',
    trialTitle: 'Draw a lighthouse with opinions',
    trialBrief: 'A beacon that judges the boats.',
    doodle: PNG_SAMPLE,
    sittingKind: 'daily',
    savedAt: 1_800_000_000_000,
    ...overrides,
  };
}

describe('sign-in draft', () => {
  it('keeps the drawing, caption and trial across the login redirect', () => {
    const store = fakeSessionWindow();
    const draft = doodleDraft();
    saveDraft(draft);
    const raw = store.getItem(DRAFT_KEY);
    expect(raw).toContain('data:image/png;base64,');
    expect(raw).toContain('Draw a lighthouse with opinions');
    expect(loadDraft()).toEqual(draft);
  });

  it('keeps a Free play sitting seed so the same assignment comes back', () => {
    fakeSessionWindow();
    const trials = freeSitting('abc123');
    const seed = 'freeplay:abc123';
    const chosen = trials[1];
    const draft = doodleDraft({
      round: 1,
      trialId: chosen.id,
      trialMode: chosen.mode,
      trialTitle: chosen.title,
      trialBrief: chosen.brief,
      sittingKind: 'free',
      sittingSeed: seed,
      scores: [7, null, null, null, null],
      verdicts: [{ score: 7, verdict: 'Needs mustard', why: 'Tidy.', oneTip: 'Be bolder.' }, null, null, null, null],
    });
    saveDraft(draft);
    const restored = loadDraft();
    expect(restored).toEqual(draft);
    const rebuilt = freeSitting((restored?.sittingSeed ?? '').slice('freeplay:'.length));
    expect(rebuilt[restored?.round ?? 0]).toEqual(chosen);
  });

  it('clears the draft after a successful hand-in', () => {
    const store = fakeSessionWindow();
    saveDraft(doodleDraft());
    expect(loadDraft()).not.toBeNull();
    clearDraft();
    expect(loadDraft()).toBeNull();
    expect(store.getItem(DRAFT_KEY)).toBeNull();
    expect(() => clearDraft()).not.toThrow();
  });

  it('drops a drawing that is not a PNG data URL and rejects unusable drafts', () => {
    fakeSessionWindow();
    const cleaned = cleanDraft(doodleDraft({ doodle: 'data:image/jpeg;base64,' + 'A'.repeat(240) }));
    expect(cleaned).not.toBeNull();
    expect(cleaned?.doodle).toBeUndefined();
    expect(cleanDraft({ text: '', round: 1, dayKey: '2026-12-29' })).toBeNull();
    expect(cleanDraft({ text: 'hi', round: 9, dayKey: '2026-12-29' })).toBeNull();
    expect(cleanDraft({ text: 'hi', round: 0, dayKey: 'today' })).toBeNull();
    expect(loadDraft()).toBeNull();
  });

  it('does nothing when sessionStorage is unavailable', () => {
    expect(() => saveDraft(doodleDraft())).not.toThrow();
    expect(loadDraft()).toBeNull();
    expect(() => clearDraft()).not.toThrow();
  });
});

describe('authorize URL builder', () => {
  it('asks for code + PKCE S256, profile usage, text models, budget 3 and 7 days, with no secret', () => {
    const url = new URL(
      buildAuthorizeUrl({
        redirectUri: 'https://brambles-parlour.vercel.app/',
        state: 'state-1234567890abcdef',
        codeChallenge: 'E'.repeat(43),
        clientId: 'pk_test_public',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://enter.pollinations.ai/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe('E'.repeat(43));
    expect(url.searchParams.get('scope')).toBe('profile usage');
    expect(url.searchParams.get('models')).toBe('text');
    expect(url.searchParams.get('budget')).toBe('3');
    expect(url.searchParams.get('expiry')).toBe('7');
    expect(url.searchParams.get('redirect_uri')).toBe('https://brambles-parlour.vercel.app/');
    expect(url.searchParams.get('client_id')).toBe('pk_test_public');
    expect(url.toString()).not.toContain('sk_');
  });

  it('omits client_id when there is no App Key', () => {
    const url = new URL(buildAuthorizeUrl({ redirectUri: 'https://x.test/', state: 's', codeChallenge: 'c' }));
    expect(url.searchParams.has('client_id')).toBe(false);
  });
});
