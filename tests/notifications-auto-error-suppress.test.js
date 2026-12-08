// tests/notifications-auto-error-suppress.test.js
// 自動エラー通知のうち、直しようのない「Script error.」を Slack に流さない判定のテスト。
//
// 背景: 当方が <script> で読むものはすべて同一オリジン（#1166 / #1169）。それでも Safari から
//   「Script error.」（ファイル名・行番号なし）が数週間に 1 件届いていた。ページに別オリジンの <script> が
//   1 つも無い状態で起きるのは、拡張機能などが外から差し込んだスクリプトの例外で、当方では直せない。
//
// notifications.js は supabase.js（env 必須）を require するためモックする。

jest.mock('../supabase', () => ({
  from: () => ({
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: { team_id: 'T000TEST', bot_token: 'xoxb-test' }, error: null }) }),
      then: (resolve, reject) => Promise.resolve({ data: [], error: null }).then(resolve, reject),
    }),
  }),
}));
jest.mock('../utils/notification', () => ({ createBulkNotifications: jest.fn() }));
jest.mock('axios');

const axios = require('axios');
const { notifyAutoError, _isUnactionableScriptError } = require('../notifications');

// 2026-11-28 に届いた通知と同じ形（Safari・別オリジン script なし・build 一致）
const opaque = (over = {}) => ({
  source: 'client',
  kind: 'window.onerror',
  message: 'Script error.',
  stack: null,
  filename: null,
  url: 'https://app.example.test/haruka.html',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
  clientBuild: 'abc123def456',
  serverBuild: 'abc123def4567890abc123def4567890abc123de',
  trace: { readyState: 'complete', opaqueCrossOriginError: true },
  ...over,
});

describe('_isUnactionableScriptError', () => {
  test('別オリジンの <script> が無いページの「Script error.」は流さない', () => {
    expect(_isUnactionableScriptError(opaque())).toBe(true);
    expect(_isUnactionableScriptError(opaque({ message: 'script error' }))).toBe(true);
    expect(_isUnactionableScriptError(opaque({ trace: { opaqueCrossOriginError: true, crossOriginScripts: [] } }))).toBe(true);
  });

  test('別オリジンの <script> が載っていれば通知する（当方の読み込み方が原因かもしれない）', () => {
    const trace = { opaqueCrossOriginError: true, crossOriginScripts: [{ src: 'https://cdn.example.test/lib.js', crossOrigin: null }] };
    expect(_isUnactionableScriptError(opaque({ trace }))).toBe(false);
  });

  test('ファイル名やスタックが付いているエラーは通知する', () => {
    expect(_isUnactionableScriptError(opaque({ filename: 'https://app.example.test/js/a.js' }))).toBe(false);
    expect(_isUnactionableScriptError(opaque({ stack: 'TypeError: x\n    at a.js:1:1' }))).toBe(false);
    expect(_isUnactionableScriptError(opaque({ message: "Cannot read properties of null (reading 'invoice')" }))).toBe(false);
  });

  test('判定材料（trace）が無い・ほかの種別・サーバー発は通知する', () => {
    expect(_isUnactionableScriptError(opaque({ trace: null }))).toBe(false);
    expect(_isUnactionableScriptError(opaque({ trace: { readyState: 'complete' } }))).toBe(false);
    expect(_isUnactionableScriptError(opaque({ kind: 'unhandledrejection' }))).toBe(false);
    expect(_isUnactionableScriptError(opaque({ source: 'server' }))).toBe(false);
    expect(_isUnactionableScriptError(null)).toBe(false);
  });
});

describe('notifyAutoError（Script error. の抑制）', () => {
  const OLD_ENV = process.env.ERROR_REPORT_SLACK_CHANNEL_URL;
  let warnSpy;
  beforeEach(() => {
    process.env.ERROR_REPORT_SLACK_CHANNEL_URL = 'https://app.slack.com/client/T000TEST/C000TEST';
    axios.post.mockReset();
    axios.post.mockResolvedValue({ data: { ok: true, ts: '1.1', channel: 'C000TEST' } });
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warnSpy.mockRestore();
    if (OLD_ENV === undefined) delete process.env.ERROR_REPORT_SLACK_CHANNEL_URL;
    else process.env.ERROR_REPORT_SLACK_CHANNEL_URL = OLD_ENV;
  });

  test('直しようのない「Script error.」は Slack に投稿せず、ログにだけ残す', async () => {
    const r = await notifyAutoError(opaque());
    expect(r).toEqual({ ok: true, skipped: 'opaque-script-error' });
    expect(axios.post).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('suppressed opaque script error'));
  });

  test('中身の分かるエラーは従来どおり Slack に投稿する', async () => {
    const r = await notifyAutoError(opaque({
      kind: 'unhandledrejection',
      message: "Cannot read properties of null (reading 'invoice') [suppress-test]",
      stack: 'TypeError: ...\n    at Object.submit (invoice-editor.js:1273:33)',
    }));
    expect(r).toEqual({ ok: true });
    expect(axios.post).toHaveBeenCalledTimes(1);
  });
});
