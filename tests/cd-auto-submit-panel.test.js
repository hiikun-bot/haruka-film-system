// クリエイティブ詳細「アップロードに続けてチェック依頼まで送る」パネル（public/js/cd-auto-submit.js）の動き。
// ブラウザは使わず、画面本体（haruka.html）が持っている変数・関数を最小限のにせもので用意して確かめる。
// いちばん大事なのは「送ってはいけないときに送らない」こと。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '../public/js/cd-auto-submit.js'), 'utf8');
const FIRST = '制作中（初稿提出前）';
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };

function setup({ status = FIRST, target = 'Dチェック', nextVisible = true, project, fresh, saveOk = true } = {}) {
  const els = {};
  const el = (id) => els[id] || (els[id] = { id, style: { display: '' }, innerHTML: '', value: '', dataset: {}, focus() {} });
  ['cd-next-step-btn', 'cd-autosubmit-panel', 'cd-comment-field', 'cd-editor-reply', 'cd-as-text'].forEach(el);
  els['cd-next-step-btn'].dataset.target = target;
  els['cd-next-step-btn'].style.display = nextVisible ? '' : 'none';
  els['cd-autosubmit-panel'].style.display = 'none';
  const proj = project || {
    project_name: '案件<A>', director_id: 'd1', sub_director_ids: ['d2'], producer_id: 'p1',
    director: { id: 'd1', nickname: 'やま', full_name: '山田 太郎' },
    sub_directors: [{ id: 'd2', full_name: '佐藤 花子' }],
    producer: { id: 'p1', full_name: '鈴木 一郎' },
  };
  const creative = { id: 'c1', status, file_name: 'sample_001', projects: proj };
  const log = { toasts: [], saves: [], fetches: [] };
  const ctx = {
    console, Set, Promise, String, Array,
    document: { getElementById: (id) => els[id] || null },
    currentCreativeDetail: creative,
    _cdRoundsCache: [],
    _cdUploadInFlight: null,
    allMembers: [],
    API: '/api/haruka',
    NameDisplay: require('../public/js/name-display.js'),
    UploadSubmitUtils: require('../utils/upload-submit'),
    esc: (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    showToast: (msg, type) => log.toasts.push([type, msg]),
    apiFetch: async (url) => {
      log.fetches.push(url);
      if (fresh === 'fail') throw new Error('network');
      return { ok: true, json: async () => (fresh || { ...creative }) };
    },
    saveCreativeDetail: async (t, extra) => {
      // 本物と同じく、この時点で連絡欄に入っている文面が送られる
      log.saves.push({ target: t, extra, comment: els['cd-comment-field'].value, reply: els['cd-editor-reply'].value });
      return saveOk;
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { ctx, els, log, creative, panel: els['cd-autosubmit-panel'] };
}

// アップロード 1 回ぶん（成功 / 失敗）を、画面本体と同じ順番で呼ぶ
const startUpload = (e) => { e.ctx._cdUploadInFlight = {}; e.ctx.cdAutoSubmitOnUploadStart(); };
const finishUpload = async (e, ok) => {
  if (ok) e.ctx.cdAutoSubmitMarkUploaded();
  e.ctx._cdUploadInFlight = null;
  e.ctx.cdAutoSubmitOnUploadSettled();
  await flush();
};

describe('出す・出さない', () => {
  test('初稿のアップロード中に、送り先と下書きつきで聞く', () => {
    const e = setup();
    startUpload(e);
    expect(e.panel.style.display).toBe('');
    expect(e.panel.innerHTML).toContain('アップロードが終わったら、Dチェック の依頼を送りますか？');
    expect(e.panel.innerHTML).toContain('やま（山田 太郎）');
    expect(e.panel.innerHTML).toContain('佐藤 花子');
    expect(e.panel.innerHTML).toContain('初稿をアップしました。');
    expect(e.panel.innerHTML).toContain('案件&lt;A&gt;'); // 名前はそのまま HTML にしない
    expect(e.panel.innerHTML).not.toContain('案件<A>');
  });
  test('Wチェックへ回す場面・「次へ」ボタンが出ていない人・送り先が未設定の案件には出さない', () => {
    for (const opt of [{ target: 'Wチェック' }, { nextVisible: false }, { project: { sub_director_ids: ['d2'] } }, { status: 'Dチェック', target: 'Pチェック' }]) {
      const e = setup(opt);
      startUpload(e);
      expect(e.panel.style.display).toBe('none');
    }
  });
  test('修正版は、前回の修正指示の箇条書きから下書きを作る', () => {
    const e = setup({ status: 'Dチェック後修正' });
    e.ctx._cdRoundsCache = [
      { kind: 'revise', comment: '・古い指摘' }, { kind: 'submit', comment: '直しました' }, { kind: 'revise', comment: '・テロップ\n・BGM' },
    ];
    startUpload(e);
    expect(e.panel.innerHTML).toContain('ご指摘の2点を直しています。');
    expect(e.panel.innerHTML).toContain('・テロップ → 修正しました');
    expect(e.panel.innerHTML).not.toContain('古い指摘');
  });
  test('連絡欄にすでに書いてあれば、下書きで上書きせずそれを使う', () => {
    const e = setup();
    e.els['cd-comment-field'].value = '自分で書いたコメント';
    startUpload(e);
    expect(e.panel.innerHTML).toContain('自分で書いたコメント');
    expect(e.panel.innerHTML).not.toContain('初稿をアップしました。');
  });
});

describe('送る', () => {
  test('「はい」→ アップロードが終わった瞬間に、案件の D 全員へ送る', async () => {
    const e = setup();
    startUpload(e);
    e.ctx.cdAutoSubmitYes();
    expect(e.panel.innerHTML).toContain('アップロードが終わったら、Dチェック の依頼を送ります');
    expect(e.log.saves).toEqual([]); // まだ送らない
    await finishUpload(e, true);
    expect(e.log.saves).toEqual([{
      target: 'Dチェック', extra: { director_user_ids: ['d1', 'd2'] },
      comment: '初稿をアップしました。\nご確認お願いします！', reply: '',
    }]);
    expect(e.log.toasts).toEqual([['success', 'やまさん・佐藤 花子さんへ Dチェック の依頼を送りました']]);
    expect(e.panel.style.display).toBe('none');
  });
  test('文面を直し、サブD のチェックを外して送る', async () => {
    const e = setup();
    startUpload(e);
    e.ctx.cdAutoSubmitOnText('直した文面');
    e.ctx.cdAutoSubmitToggleSub('d2', false);
    e.ctx.cdAutoSubmitYes();
    await finishUpload(e, true);
    expect(e.log.saves[0]).toMatchObject({ extra: { director_user_ids: ['d1'] }, comment: '直した文面' });
  });
  test('Pチェック後修正は、案件の P へ。文面は「連絡・確認事項」の欄に入る', async () => {
    const e = setup({ status: 'Pチェック後修正', target: 'Pチェック' });
    startUpload(e);
    e.ctx.cdAutoSubmitYes();
    await finishUpload(e, true);
    expect(e.log.saves[0]).toMatchObject({ target: 'Pチェック', extra: { producer_user_ids: ['p1'] }, comment: '' });
    expect(e.log.saves[0].reply).toContain('修正版をアップしました。');
  });
  test('先にアップロードが終わった場合は「送りますか？」のまま待ち、「はい」ですぐ送る', async () => {
    const e = setup();
    startUpload(e);
    await finishUpload(e, true);
    expect(e.log.saves).toEqual([]);
    expect(e.panel.innerHTML).toContain('アップロードが終わりました。Dチェック の依頼を送りますか？');
    e.ctx.cdAutoSubmitYes();
    await flush();
    expect(e.log.saves.length).toBe(1);
  });
});

describe('送らない', () => {
  test('アップロードが失敗・キャンセルしたら、予約していても送らない', async () => {
    const e = setup();
    startUpload(e);
    e.ctx.cdAutoSubmitYes();
    await finishUpload(e, false);
    expect(e.log.saves).toEqual([]);
    expect(e.log.toasts).toEqual([['warn', 'アップロードできなかったため、チェック依頼は送っていません']]);
    expect(e.panel.style.display).toBe('none');
  });
  test('「いいえ」なら送らない。手を付けていない自動の下書きは連絡欄に入れない', async () => {
    const e = setup();
    startUpload(e);
    e.ctx.cdAutoSubmitNo();
    await finishUpload(e, true);
    expect(e.log.saves).toEqual([]);
    expect(e.panel.style.display).toBe('none');
    expect(e.els['cd-comment-field'].value).toBe('');
  });
  test('「いいえ」でも、自分で直した文面は連絡欄に残る', async () => {
    const e = setup();
    startUpload(e);
    e.ctx.cdAutoSubmitOnText('あとで送る用に書いた文面');
    e.ctx.cdAutoSubmitNo();
    await finishUpload(e, true);
    expect(e.log.saves).toEqual([]);
    expect(e.els['cd-comment-field'].value).toBe('あとで送る用に書いた文面');
  });
  test('予約を取り消したら送らない', async () => {
    const e = setup();
    startUpload(e);
    e.ctx.cdAutoSubmitYes();
    e.ctx.cdAutoSubmitUndo();
    await finishUpload(e, true);
    expect(e.log.saves).toEqual([]);
  });
  test('待っている間に別のクリエイティブを開いていたら送らない', async () => {
    const e = setup();
    startUpload(e);
    e.ctx.cdAutoSubmitYes();
    e.ctx.currentCreativeDetail = { id: 'c2', status: FIRST, projects: {} };
    e.ctx.cdAutoSubmitOnOpen();
    expect(e.panel.style.display).toBe('none');
    await finishUpload(e, true);
    expect(e.log.saves).toEqual([]);
    expect(e.log.toasts[0][0]).toBe('warn');
  });
  test('待っている間に工程や担当が変わっていたら送らない', async () => {
    for (const fresh of [
      { id: 'c1', status: 'Dチェック', projects: { director_id: 'd1' } },
      { id: 'c1', status: FIRST, projects: { director_id: 'd9' } },
    ]) {
      const e = setup({ fresh });
      startUpload(e);
      e.ctx.cdAutoSubmitYes();
      await finishUpload(e, true);
      expect(e.log.saves).toEqual([]);
      expect(e.log.toasts[0][1]).toContain('工程か担当が変わっている');
    }
  });
  test('最新の読み込みに失敗しただけなら、止めずに送る（保存側の検査に任せる）', async () => {
    const e = setup({ fresh: 'fail' });
    startUpload(e);
    e.ctx.cdAutoSubmitYes();
    await finishUpload(e, true);
    expect(e.log.saves.length).toBe(1);
  });
  test('修正版で文面が空なら、予約させない', async () => {
    const e = setup({ status: 'Dチェック後修正' });
    startUpload(e);
    e.ctx.cdAutoSubmitOnText('   ');
    e.ctx.cdAutoSubmitYes();
    expect(e.log.toasts[0][0]).toBe('warn');
    await finishUpload(e, true);
    expect(e.log.saves).toEqual([]);
  });
  test('保存に失敗したら、送ったことにしない（パネルを残してやり直せる）', async () => {
    const e = setup({ saveOk: false });
    startUpload(e);
    e.ctx.cdAutoSubmitYes();
    await finishUpload(e, true);
    expect(e.log.toasts.filter(t => t[0] === 'success')).toEqual([]);
    expect(e.panel.style.display).toBe('');
    expect(e.panel.innerHTML).toContain('はい、送る');
  });
});

describe('片づけ', () => {
  test('あとで詳細を開き直したら、古い「送りますか？」を残さない', async () => {
    const e = setup();
    startUpload(e);
    await finishUpload(e, true);
    expect(e.panel.style.display).toBe('');
    e.ctx.cdAutoSubmitOnOpen();
    expect(e.panel.style.display).toBe('none');
    e.ctx.cdAutoSubmitYes(); // 何も起きない
    await flush();
    expect(e.log.saves).toEqual([]);
  });
  test('アップロードを取り消したら、パネルも閉じる（ファイル無しで送らせない）', async () => {
    const e = setup();
    startUpload(e);
    await finishUpload(e, true);
    e.ctx.cdAutoSubmitReset();
    expect(e.panel.style.display).toBe('none');
    e.ctx.cdAutoSubmitYes();
    await flush();
    expect(e.log.saves).toEqual([]);
  });
  test('アップロード中に同じクリエイティブを開き直しても、予約は生きている', async () => {
    const e = setup();
    startUpload(e);
    e.ctx.cdAutoSubmitYes();
    e.ctx.cdAutoSubmitOnOpen();
    expect(e.panel.innerHTML).toContain('依頼を送ります');
    await finishUpload(e, true);
    expect(e.log.saves.length).toBe(1);
  });
  test('送っている最中だけ、二重送信の歯止めが立つ', async () => {
    const e = setup();
    startUpload(e);
    expect(e.ctx.cdAutoSubmitIsSending()).toBe(false);
    e.ctx.cdAutoSubmitYes();
    e.ctx.cdAutoSubmitMarkUploaded();
    e.ctx._cdUploadInFlight = null;
    e.ctx.cdAutoSubmitOnUploadSettled();
    expect(e.ctx.cdAutoSubmitIsSending()).toBe(true);
    await flush();
    expect(e.ctx.cdAutoSubmitIsSending()).toBe(false);
  });
});
