// tests/helpers/list-perf-fake.js（一覧系 API の特性テスト用の偽 supabase）の自己点検。
// 特性テストの土台なので、「select どおりに列を返す」「段を正しく数える」ことをここで確かめておく。
const fake = require('./helpers/list-perf-fake');
const db = fake.client;

beforeEach(() => {
  fake.reset();
  fake.state.tables = {
    users: [
      { id: 'u1', full_name: '山田', nickname: 'やま', avatar_url: 'data:image/png;base64,AAAA', team_id: 't1' },
      { id: 'u2', full_name: '佐藤', nickname: null, avatar_url: null, team_id: null },
    ],
    teams: [
      { id: 't1', team_code: 'B', director_id: 'u1', producer_id: null },
      { id: 't2', team_code: 'A', director_id: null, producer_id: 'u2' },
    ],
    team_members: [
      { team_id: 't1', user_id: 'u1', leader_rank: 'leader' },
      { team_id: 't1', user_id: 'u2', leader_rank: null },
    ],
    items: [
      { id: 'i1', kind: 'video_short', status: '納品', team_id: 't1', due: '2026-12-20' },
      { id: 'i2', kind: 'videoXlong', status: null, team_id: 't2', due: null },
      { id: 'i3', kind: 'design_banner', status: '制作中', team_id: null, due: '2026-12-10' },
    ],
  };
  fake.state.relations = {
    teams: {
      'users!teams_director_id_fkey': { table: 'users', kind: 'one', local: 'director_id' },
      director_id: { table: 'users', kind: 'one', local: 'director_id' },
      team_members: { table: 'team_members', kind: 'many', foreign: 'team_id' },
    },
    items: { teams: { table: 'teams', kind: 'one', local: 'team_id' } },
  };
});

describe('select どおりに列を返す', () => {
  test('書いた列だけ・書いた順で返す（書いていない base64 の列は返さない）', async () => {
    const { data, error } = await db.from('users').select('id, full_name').order('id');
    expect(error).toBeNull();
    expect(data).toEqual([{ id: 'u1', full_name: '山田' }, { id: 'u2', full_name: '佐藤' }]);
    expect(Object.keys(data[0])).toEqual(['id', 'full_name']);
    expect(JSON.stringify(data)).not.toContain('base64');
  });

  test('* は表の全列。埋め込みは 1 件（オブジェクト / null）と複数（配列）を区別し、別名も付く', async () => {
    const { data } = await db.from('teams')
      .select(`*,
        director:users!teams_director_id_fkey(id, nickname, avatar_url),
        team_members(user_id, leader_rank)`)
      .order('team_code');
    expect(data).toEqual([
      { id: 't2', team_code: 'A', director_id: null, producer_id: 'u2', director: null, team_members: [] },
      {
        id: 't1', team_code: 'B', director_id: 'u1', producer_id: null,
        director: { id: 'u1', nickname: 'やま', avatar_url: 'data:image/png;base64,AAAA' },
        team_members: [{ user_id: 'u1', leader_rank: 'leader' }, { user_id: 'u2', leader_rank: null }],
      },
    ]);
  });

  test('返した行を書き換えても、元の表は変わらない', async () => {
    const { data } = await db.from('users').select('id, full_name');
    data[0].full_name = '書き換え';
    const again = await db.from('users').select('id, full_name');
    expect(again.data[0].full_name).toBe('山田');
  });

  test('表に無い列・無い埋め込み・無い表は、PostgREST と同じ形のエラーになる', async () => {
    const col = await db.from('users').select('id, hide_birth_year');
    expect(col).toEqual({ data: null, count: null, error: { code: '42703', message: 'column users.hide_birth_year does not exist' } });
    expect(/column .+ does not exist/.test(col.error.message)).toBe(true);
    const rel = await db.from('teams').select('id, producer:users!teams_producer_id_fkey(id)');
    expect(rel.error.code).toBe('PGRST200');
    const tbl = await db.from('nope').select('id');
    expect(tbl.error.code).toBe('42P01');
    const filt = await db.from('users').select('id').eq('nope', 1);
    expect(filt.error.code).toBe('42703');
  });
});

describe('絞り込み・並び順・件数', () => {
  const ids = (r) => r.data.map(x => x.id);

  test('eq / neq（NULL は落ちる）/ in / not is null', async () => {
    expect(ids(await db.from('items').select('id').eq('status', '納品'))).toEqual(['i1']);
    expect(ids(await db.from('items').select('id').neq('status', '納品'))).toEqual(['i3']);
    expect(ids(await db.from('items').select('id').in('id', ['i1', 'i3']))).toEqual(['i1', 'i3']);
    expect(ids(await db.from('items').select('id').not('due', 'is', null))).toEqual(['i1', 'i3']);
  });

  test('like の _ は 1 文字・% は任意の文字列。or は , 区切りのどれか', async () => {
    expect(ids(await db.from('items').select('id').like('kind', 'video_%'))).toEqual(['i1', 'i2']);
    expect(ids(await db.from('items').select('id').or('kind.like.design_%,id.in.(i2),status.eq.なし'))).toEqual(['i2', 'i3']);
    expect(ids(await db.from('items').select('id').or('kind.ilike.%LONG%,status.is.null'))).toEqual(['i2']);
  });

  test('埋め込み先の列で絞る: !inner なら親ごと落ち、無ければ埋め込みが null になる', async () => {
    const inner = await db.from('items').select('id, teams!inner(id, team_code)').eq('teams.team_code', 'A');
    expect(inner.data).toEqual([{ id: 'i2', teams: { id: 't2', team_code: 'A' } }]);
    const left = await db.from('items').select('id, teams(id)').eq('teams.team_code', 'A').order('id');
    expect(left.data).toEqual([{ id: 'i1', teams: null }, { id: 'i2', teams: { id: 't2' } }, { id: 'i3', teams: null }]);
    const viaOr = await db.from('items').select('id, teams!inner(id)').or('team_code.eq.B,team_code.eq.Z', { foreignTable: 'teams' });
    expect(ids(viaOr)).toEqual(['i1']);
  });

  test('order の NULL の位置・range・count・head・maybeSingle', async () => {
    expect(ids(await db.from('items').select('id').order('due', { ascending: true, nullsFirst: false }))).toEqual(['i3', 'i1', 'i2']);
    expect(ids(await db.from('items').select('id').order('due', { ascending: false }))).toEqual(['i2', 'i1', 'i3']);
    const paged = await db.from('items').select('id', { count: 'exact' }).order('id').range(1, 1);
    expect(paged).toEqual({ data: [{ id: 'i2' }], error: null, count: 3 });
    const head = await db.from('items').select('id', { count: 'exact', head: true }).like('kind', 'video_%');
    expect(head).toEqual({ data: null, error: null, count: 2 });
    expect((await db.from('users').select('id').eq('id', 'u2').maybeSingle()).data).toEqual({ id: 'u2' });
    expect((await db.from('users').select('id').eq('id', 'nope').maybeSingle())).toEqual({ data: null, error: null, count: null });
    expect((await db.from('users').select('id').maybeSingle()).error.code).toBe('PGRST116');
  });

  test('失敗の注入（failWhen）', async () => {
    fake.state.failWhen = (q) => (q.table === 'teams' ? { message: 'boom', code: 'XX000' } : null);
    expect((await db.from('teams').select('id')).error).toEqual({ message: 'boom', code: 'XX000' });
    expect((await db.from('users').select('id')).error).toBeNull();
  });
});

describe('直列の DB 往復の段数を数える', () => {
  test('同時に出した問い合わせは 1 段。結果を待ってから出した問い合わせは次の段', async () => {
    const [a, b] = await Promise.all([db.from('users').select('id'), db.from('teams').select('id')]);
    expect(a.data).toHaveLength(2);
    expect(b.data).toHaveLength(2);
    expect(fake.stages()).toBe(1);
    await db.from('items').select('id').eq('team_id', a.data[0].id);
    expect(fake.stages()).toBe(2);
    expect(fake.queries()).toEqual([
      '1| users select(id)',
      '1| teams select(id)',
      '2| items select(id) eq(team_id,u1)',
    ]);
    expect(fake.queriesSorted()).toEqual([
      'items select(id) eq(team_id,u1)',
      'teams select(id)',
      'users select(id)',
    ]);
  });

  test('先に始めておいた問い合わせ（.then で開始）は、あとで await しても最初の段のまま', async () => {
    const early = db.from('teams').select('id').then(r => r);
    await db.from('users').select('id');
    await early;
    expect(fake.queries()).toEqual(['1| teams select(id)', '1| users select(id)']);
    expect(fake.stages()).toBe(1);
  });

  test('await するまで実行されない（supabase-js のビルダーと同じ）', async () => {
    const lazy = db.from('teams').select('id');
    await db.from('users').select('id');
    expect(fake.queries()).toEqual(['1| users select(id)']);
    await lazy;
    expect(fake.queries()).toEqual(['1| users select(id)', '2| teams select(id)']);
  });

  test('記録には count / 並び順 / range / 取り方も残る', async () => {
    await db.from('items').select('id, kind', { count: 'exact' }).neq('status', '納品')
      .order('due', { ascending: true, nullsFirst: false }).range(0, 49);
    await db.from('users').select('id').eq('id', 'u1').maybeSingle();
    expect(fake.queries()).toEqual([
      '1| items select(id,kind) count=exact neq(status,納品) order(due.asc.nullslast) range(0,49)',
      '2| users select(id) eq(id,u1) maybeSingle',
    ]);
  });
});
