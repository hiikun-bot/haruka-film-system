// 請求書エディタ: 同じ CR に同じ役割（ディレクター / プロデューサー）でほかの人も登録されているときの注意書き
// （ADR 046 追補 2026-11-30（2））。知らせるだけで、金額・提出チェックには使わない純関数。
const IE = require('../../utils/invoice-editor');

const base = {
  id: 'c1', file_name: 'x.mp4',
  delivered_director_ids: ['d1'], delivered_producer_ids: ['p1'],
  projects: { director_id: 'd9', producer_id: 'p9' },
  creative_assignments: [
    { user_id: 'e1', role: 'editor' },
    { user_id: 'd1', role: 'director' },
    { user_id: 'd2', role: 'director' },
  ],
};

describe('coAssigneeIds（同じ役割で請求しうる、ほかの人）', () => {
  test('ディレクターが 2 人登録されていれば、お互いが相手として出る', () => {
    expect(IE.coAssigneeIds(base, 'd1', 'director_fee')).toEqual(['d2']);
    expect(IE.coAssigneeIds(base, 'd2', 'director_fee')).toEqual(['d1']);
  });

  test('自分だけなら空。編集など、ほかの費目は対象外', () => {
    const solo = { ...base, creative_assignments: [{ user_id: 'e1', role: 'editor' }, { user_id: 'd1', role: 'director' }] };
    expect(IE.coAssigneeIds(solo, 'd1', 'director_fee')).toEqual([]);
    expect(IE.coAssigneeIds(base, 'e1', 'base_fee')).toEqual([]);
    expect(IE.coAssigneeIds(base, 'd1', 'hourly_fee')).toEqual([]);
  });

  test('納品時スナップショットのディレクターも相手に数える（担当に入っていなくても）', () => {
    const c = { ...base, delivered_director_ids: ['d7'], creative_assignments: [{ user_id: 'd2', role: 'director' }] };
    expect(IE.coAssigneeIds(c, 'd2', 'director_fee')).toEqual(['d7']);
    // スナップショットが無ければ案件のディレクター
    const c2 = { ...base, delivered_director_ids: [], creative_assignments: [{ user_id: 'd2', role: 'director' }] };
    expect(IE.coAssigneeIds(c2, 'd2', 'director_fee')).toEqual(['d9']);
  });

  test('同じ人を重ねて数えない。3 人なら自分以外の 2 人', () => {
    const c = { ...base, creative_assignments: [...base.creative_assignments, { user_id: 'd3', role: 'director' }, { user_id: 'd2', role: 'director' }] };
    expect(IE.coAssigneeIds(c, 'd1', 'director_fee')).toEqual(['d2', 'd3']);
  });

  test('director_as_editor・Wチェックは相手に数えない', () => {
    const c = { ...base, creative_assignments: [{ user_id: 'd1', role: 'director' }, { user_id: 'x1', role: 'director_as_editor' }, { user_id: 'w1', role: 'wcheck' }] };
    expect(IE.coAssigneeIds(c, 'd1', 'director_fee')).toEqual([]);
  });

  test('プロデュース費はプロデューサー同士で見る（ディレクターは混ぜない）', () => {
    const c = { ...base, creative_assignments: [...base.creative_assignments, { user_id: 'p2', role: 'producer' }] };
    expect(IE.coAssigneeIds(c, 'p2', 'producer_fee')).toEqual(['p1']);
    expect(IE.coAssigneeIds(c, 'p1', 'producer_fee')).toEqual(['p2']);
  });

  test('担当が users を入れ子で持つ形（a.users.id）でも読める', () => {
    const c = { ...base, delivered_director_ids: [], projects: {}, creative_assignments: [{ users: { id: 'd1' }, role: 'director' }, { users: { id: 'd2' }, role: 'director' }] };
    expect(IE.coAssigneeIds(c, 'd1', 'director_fee')).toEqual(['d2']);
  });

  test('受取人指定で自分だけに付く役割は、ほかの人が請求できないので空', () => {
    expect(IE.coAssigneeIds(base, 'd1', 'director_fee', { designatedRoles: ['director'], blockedRoles: [] })).toEqual([]);
    expect(IE.coAssigneeIds(base, 'd1', 'director_fee', { designatedRoles: [], blockedRoles: ['director'] })).toEqual([]);
    // 別の役割の指定は影響しない
    expect(IE.coAssigneeIds(base, 'd1', 'director_fee', { designatedRoles: ['producer'], blockedRoles: [] })).toEqual(['d2']);
  });

  test('引数が欠けていても落ちない', () => {
    expect(IE.coAssigneeIds(null, 'd1', 'director_fee')).toEqual([]);
    expect(IE.coAssigneeIds(base, null, 'director_fee')).toEqual([]);
    expect(IE.coAssigneeIds({ id: 'c' }, 'd1', 'director_fee')).toEqual([]);
  });
});

describe('coAssigneeNote（行の下に出す文面）', () => {
  test('1 人: 名前・役割・参考単価が入り、言い切らずに確認を促す', () => {
    const s = IE.coAssigneeNote(['はな（山田 花子）'], 'director_fee', 1000);
    expect(s).toBe('⚠ はな（山田 花子）さんもディレクターとして登録されています（ディレクション費の参考単価は1本 1,000円です）。どなたが請求するか、念のためご確認ください');
  });

  test('複数人は「・」でつなぐ。プロデュース費はプロデューサー', () => {
    const s = IE.coAssigneeNote(['A', 'B'], 'producer_fee', 500);
    expect(s).toContain('⚠ Aさん・Bさんもプロデューサーとして登録されています');
    expect(s).toContain('プロデュース費の参考単価は1本 500円です');
  });

  test('参考単価が無い・0 のときは金額を添えない', () => {
    for (const p of [null, undefined, 0, '']) {
      const s = IE.coAssigneeNote(['A'], 'director_fee', p);
      expect(s).toBe('⚠ Aさんもディレクターとして登録されています。どなたが請求するか、念のためご確認ください');
    }
  });

  test('名前が空・対象外の費目なら空文字（注意書きを出さない）', () => {
    expect(IE.coAssigneeNote([], 'director_fee', 1000)).toBe('');
    expect(IE.coAssigneeNote(['', '  ', null], 'director_fee', 1000)).toBe('');
    expect(IE.coAssigneeNote(null, 'director_fee', 1000)).toBe('');
    expect(IE.coAssigneeNote(['A'], 'base_fee', 1000)).toBe('');
  });
});

describe('ブラウザ（UMD）でも注意書きの文面を作れる', () => {
  test('MyStatsUtils が無い環境でも coAssigneeNote は動く', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '../../utils/invoice-editor.js'), 'utf8');
    const self = {};
    // eslint-disable-next-line no-new-func
    new Function('self', 'module', src)(self, undefined);
    expect(typeof self.InvoiceEditorCalc.coAssigneeNote).toBe('function');
    expect(self.InvoiceEditorCalc.coAssigneeNote(['A'], 'director_fee', 1000)).toContain('Aさんもディレクター');
  });
});
