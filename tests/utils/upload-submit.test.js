// アップロードに続けてチェック依頼まで送る機能の、判定と文面の下書き（純関数）
const U = require('../../utils/upload-submit');

describe('planFor: 出してよい場面', () => {
  const project = { director_id: 'd1', sub_director_ids: ['d2', 'd1', null, 'd2'], producer_id: 'p1', sub_producer_ids: ['p2'] };

  test('初稿: 制作中 → Dチェック。送り先は案件のメインD＋サブD（重複・空・メイン本人は除く）', () => {
    expect(U.planFor({ status: '制作中（初稿提出前）', target: 'Dチェック', project }))
      .toEqual({ target: 'Dチェック', kind: 'first', mainId: 'd1', subIds: ['d2'] });
  });
  test('修正版: Dチェック後修正 → Dチェック / Pチェック後修正 → Pチェック', () => {
    expect(U.planFor({ status: 'Dチェック後修正', target: 'Dチェック', project }))
      .toMatchObject({ kind: 'revision', mainId: 'd1' });
    expect(U.planFor({ status: 'Pチェック後修正', target: 'Pチェック', project }))
      .toEqual({ target: 'Pチェック', kind: 'revision', mainId: 'p1', subIds: ['p2'] });
  });
  test('Wチェックへ回す・クライアントへ再提出は対象外（今までどおり下のボタンから）', () => {
    expect(U.planFor({ status: '制作中（初稿提出前）', target: 'Wチェック', project })).toBeNull();
    expect(U.planFor({ status: 'Wチェック後修正', target: 'Wチェック', project })).toBeNull();
    expect(U.planFor({ status: 'クライアントチェック後修正', target: 'クライアントチェック中', project })).toBeNull();
  });
  test('チェックする側の工程・行き先が食い違うとき・ボタンが出ていないときは出さない', () => {
    expect(U.planFor({ status: 'Dチェック', target: 'Pチェック', project })).toBeNull();
    expect(U.planFor({ status: 'Dチェック後修正', target: 'Pチェック', project })).toBeNull();
    expect(U.planFor({ status: '制作中（初稿提出前）', target: null, project })).toBeNull();
    expect(U.planFor({ status: '未着手', target: '制作中（初稿提出前）', project })).toBeNull();
    expect(U.planFor(null)).toBeNull();
  });
  test('案件に送り先（メインの D / P）が決まっていなければ出さない', () => {
    expect(U.planFor({ status: '制作中（初稿提出前）', target: 'Dチェック', project: { sub_director_ids: ['d2'] } })).toBeNull();
    expect(U.planFor({ status: 'Pチェック後修正', target: 'Pチェック', project: { director_id: 'd1' } })).toBeNull();
  });
});

describe('extractPoints: 修正指示から指摘を拾う', () => {
  test('箇条書きの行と、時間で始まる行だけを拾う', () => {
    const text = [
      'お疲れさまです！全体的にいい感じです。',
      '・冒頭のテロップを大きく',
      '- BGMの音量を下げる',
      '1. ラストのロゴを差し替え',
      '② 色味を明るく',
      '（3）カットを詰める',
      '0:12 誤字があります',
      '',
      'よろしくお願いします。',
    ].join('\n');
    expect(U.extractPoints(text)).toEqual([
      '冒頭のテロップを大きく', 'BGMの音量を下げる', 'ラストのロゴを差し替え', '色味を明るく', 'カットを詰める', '0:12 誤字があります',
    ]);
  });
  test('時間だけの行は、すぐ下の行とあわせて 1 件にする（下の行を別の 1 件として数えない）', () => {
    const text = [
      '00:00:31:27',
      'テロップの誤字を直してください',
      '',
      '00:07:04:00',
      '・BGMを少し下げる',
      '補足です。全体の音量はそのままで大丈夫です',
      '',
      '０：１２',
      'ロゴを差し替え',
    ].join('\n');
    expect(U.extractPoints(text)).toEqual([
      '00:00:31:27 テロップの誤字を直してください', '00:07:04:00 BGMを少し下げる', '０：１２ ロゴを差し替え',
    ]);
  });
  test('時間だけの行でも、下が空行・次の時間の行ならつなげない', () => {
    expect(U.extractPoints('0:12\n\nここは別の段落です')).toEqual(['0:12']);
    expect(U.extractPoints('0:12\n0:30 誤字があります')).toEqual(['0:12', '0:30 誤字があります']);
    expect(U.extractPoints('0:12〜0:20:\nカットを詰める')).toEqual(['0:12〜0:20 カットを詰める']);
  });
  test('時間と中身が同じ行にあれば、下の行はつなげない', () => {
    expect(U.extractPoints('0:12 誤字があります\nよろしくお願いします')).toEqual(['0:12 誤字があります']);
  });
  test('つなげたあとも 60 文字で切る', () => {
    const [p] = U.extractPoints('00:00:31:27\n' + 'あ'.repeat(200));
    expect(Array.from(p).length).toBe(60);
    expect(p.startsWith('00:00:31:27 あ')).toBe(true);
    expect(p.endsWith('…')).toBe(true);
  });
  test('ふつうの文章だけなら 1 件も拾わない（あいさつに「修正しました」を付けない）', () => {
    expect(U.extractPoints('テロップをもう少し大きくしてください。\nあとBGMも下げてほしいです。')).toEqual([]);
    expect(U.extractPoints('')).toEqual([]);
    expect(U.extractPoints(null)).toEqual([]);
  });
  test('「1.5倍速に」のような小数を番号と読まない', () => {
    expect(U.extractPoints('1.5倍速にしてください')).toEqual([]);
    expect(U.extractPoints('1. 5秒短く')).toEqual(['5秒短く']);
  });
  test('長い指摘は切り詰める。印だけの行は拾わない', () => {
    const [p] = U.extractPoints('・' + 'あ'.repeat(200));
    expect(Array.from(p).length).toBe(60);
    expect(p.endsWith('…')).toBe(true);
    expect(U.extractPoints('・\n-  ')).toEqual([]);
  });
});

describe('buildDraft: 文面の下書き', () => {
  test('初稿', () => {
    expect(U.buildDraft({ kind: 'first' })).toBe('初稿をアップしました。\nご確認お願いします！');
  });
  test('修正版: 指摘を並べて「修正しました」を付ける', () => {
    expect(U.buildDraft({ kind: 'revision', instruction: '・テロップ\n・BGM' })).toBe(
      ['修正版をアップしました。', 'ご指摘の2点を直しています。', '・テロップ → 修正しました', '・BGM → 修正しました', 'ご確認お願いします！'].join('\n'));
  });
  test('修正版: 箇条書きが無ければ並べない', () => {
    expect(U.buildDraft({ kind: 'revision', instruction: 'もう少し明るくお願いします。' })).toBe(
      ['修正版をアップしました。', 'ご指摘いただいた点を直しています。', 'ご確認お願いします！'].join('\n'));
    expect(U.buildDraft({ kind: 'revision' })).toContain('ご指摘いただいた点を直しています。');
  });
  test('指摘が多いときは 8 件まで並べ、残りは件数だけ', () => {
    const draft = U.buildDraft({ kind: 'revision', instruction: Array.from({ length: 11 }, (_, i) => `・指摘${i + 1}`).join('\n') });
    expect(draft).toContain('ご指摘の11点を直しています。');
    expect(draft).toContain('・指摘8 → 修正しました');
    expect(draft).not.toContain('指摘9 →');
    expect(draft).toContain('…ほか3点');
  });
  test('1 行に 1 文（「。」のあとに同じ行で文を続けない）', () => {
    for (const d of [U.buildDraft({ kind: 'first' }), U.buildDraft({ kind: 'revision', instruction: '・A\n・B' })]) {
      for (const line of d.split('\n')) expect(line).not.toMatch(/。./);
    }
  });
});

describe('textError / sentMessage', () => {
  test('修正版は文面が必須。初稿は空でもよい', () => {
    expect(U.textError('revision', '  ')).toMatch(/修正した内容/);
    expect(U.textError('revision', '直しました')).toBeNull();
    expect(U.textError('first', '')).toBeNull();
  });
  test('長すぎる文面は止める', () => {
    expect(U.textError('first', 'あ'.repeat(2001))).toMatch(/2000/);
    expect(U.textError('first', 'あ'.repeat(2000))).toBeNull();
  });
  test('送ったあとのお知らせ', () => {
    expect(U.sentMessage(['Aさん'], 'Dチェック')).toBe('Aさんへ Dチェック の依頼を送りました');
    expect(U.sentMessage(['Aさん', 'Bさん', 'Cさん'], 'Pチェック')).toBe('Aさん・Bさん ほか1人へ Pチェック の依頼を送りました');
    expect(U.sentMessage([], 'Dチェック')).toBe('担当の方へ Dチェック の依頼を送りました');
  });
});
