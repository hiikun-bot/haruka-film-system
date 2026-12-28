/* 自分でキャラを作るモードの部品表と、保存・受けわたし。
   選んだ番号だけを保存する（sel）。知らない値は最初の選択肢に戻すので、もらったコードを読んでも安全。 */
const PARTS = [
  ['ears', '耳', [['round', 'まる'], ['point', 'とんがり'], ['long', 'ながい'], ['koala', 'ふわふわ'], ['sheep', 'よこ'], ['elephant', 'おおきい'], ['', 'なし']]],
  ['face', '顔', [['muzzle', 'ふつう'], ['beak', 'くちばし'], ['snout', 'おおきな口'], ['trunk', 'ながい鼻'], ['plain', 'つるん'], ['pig', 'ぶた鼻']]],
  ['deco', '頭のかざり', [['', 'なし'], ['beret', 'ベレー帽'], ['knit', 'ニット帽'], ['cap', 'キャップ'], ['goggles', 'ゴーグル'], ['phones', 'ヘッドホン'], ['horn', 'つの'], ['bolt', 'イナズマ'], ['spout', 'しぶき'], ['horns', 'ちいさな角'], ['antler', 'えだ角'], ['comb', 'とさか']]],
  ['glasses', 'めがね', [['', 'なし'], ['1', 'あり']]],
  ['pat', '体の特ちょう', [['', 'なし'], ['spots', 'ぶち'], ['mane', 'たてがみ'], ['wool', 'もこもこ'], ['spikes', 'とげとげ'], ['shell', 'こうら'], ['stripes', 'しま']]],
  ['arm', 'うで', [['', 'て'], ['wings', 'つばさ']]],
  ['neck', '首もと', [['scarf', 'マフラー'], ['bow', '蝶ネクタイ'], ['tie', 'ネクタイ'], ['hood', 'フード'], ['none', 'なし']]],
  ['tail', 'しっぽ', [['ball', 'まる'], ['bushy', 'ふさふさ'], ['thick', 'ふとい'], ['curl', 'くるん'], ['ring', 'しましま'], ['flat', 'ひらたい'], ['spiral', 'うずまき'], ['fluke', 'おびれ'], ['fan', 'はねかざり'], ['none', 'なし'], ['long', 'ほそながい'], ['tuft', 'ふさつき']]],
  ['hold', '持ちもの', [['', 'なし'], ['mega', 'メガホン'], ['clap', 'カチンコ'], ['camera', 'カメラ'], ['laptop', 'ノートPC'], ['tablet', 'ペンタブ'], ['phone', 'スマホ'], ['book', '本'], ['bulb', '電球'], ['gear', '歯車'], ['wheel', '色相環'], ['remote', '送信機'], ['bag', '鞄'], ['glass', '虫眼鏡'], ['chart', 'グラフ']]],
  ['mask', '目のまわり', [['', 'なし'], ['dark', 'くろ'], ['brown', 'ちゃ'], ['cream', 'しろ']]],
  ['limb', '耳と手足', [['', '体と同じ'], ['dark', 'くろ'], ['brown', 'ちゃ'], ['cream', 'しろ']]],
];
const SHADE = { dark: 0x35333d, brown: 0x6b4128, cream: 0xfaf0e0 };
const SWATCH = [0xe9a24b, 0xe5782f, 0x8f5530, 0xfaf0e0, 0xa9a7b2, 0x3a3a44, 0xf58d92, 0xd9534a, 0xffcb1f, 0xb5c94c, 0x55b98a, 0x1f8580, 0x4f9bd6, 0x2a3a66, 0xa57fce, 0xd9bd94, 0xfbc9c6];
const TINTS = [['c', '体の色', 0], ['f', '顔の色', 3], ['coat', '服の色', 13], ['accent', '小物の色', 11]];
const newSel = () => ({ kind: '', name: '', role: '', phrase: '', cm: 90, ...Object.fromEntries(PARTS.map(([k]) => [k, 0])), ...Object.fromEntries(TINTS.map(([k, , v]) => [k, v])) });
const randSel = s => { const r = n => Math.floor(Math.random() * n); for (const [k, , o] of PARTS) s[k] = r(o.length); for (const [k] of TINTS) s[k] = r(SWATCH.length); s.cm = 65 + r(56); return s; };
function cleanSel(o) {
  const s = newSel(), n = (v, m, d) => Number.isInteger(v) && v >= 0 && v < m ? v : d, t = (v, m) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, m);
  for (const [k, , a] of PARTS) s[k] = n(o?.[k], a.length, 0); for (const [k, , d] of TINTS) s[k] = n(o?.[k], SWATCH.length, d);
  s.kind = t(o?.kind, 10); s.name = t(o?.name, 10); s.role = t(o?.role, 16); s.phrase = t(o?.phrase, 20); s.cm = Math.max(65, Math.min(120, Number(o?.cm) || 90)); return s;
}
function selToChar(sel, id, k = 0) {
  const s = cleanSel(sel), v = Object.fromEntries(PARTS.map(([a, , o]) => [a, o[s[a]][0]])), col = Object.fromEntries(TINTS.map(([a]) => [a, SWATCH[s[a]]])), a = col.accent;
  const d = { id, made: true, animal: s.kind || 'オリジナル', name: s.name || 'なまえ', role: s.role || 'メンバー', cm: s.cm, trait: 'じぶん流', skill: s.role || 'これから', item: PARTS[8][2][s.hold][1], phrase: s.phrase || 'よろしくね！', say: '世界にひとりだけのキャラだよ。', zone: 'cafe', home: [-3 + k % 6 * 1.2, 7.3 - Math.floor(k / 6)],
    c: col.c, coat: col.coat, neck: [v.neck, a], ears: v.ears, tail: v.tail, hold: v.hold || null };
  if (v.face !== 'plain') d.f = col.f; if (v.face === 'beak') { d.beak = C.yellow; d.feet = C.yellow; } if (v.face === 'snout') d.snout = 1; if (v.face === 'trunk') { d.trunk = 1; delete d.f; }
  if (['beret', 'knit', 'cap', 'goggles'].includes(v.deco)) d.hat = [v.deco, a]; if (v.deco === 'phones') d.phones = C.dark; if (['horn', 'bolt', 'spout', 'horns', 'antler', 'comb'].includes(v.deco)) d[v.deco] = 1;
  if (v.face === 'pig') d.pig = 1; if (v.mask) { d.mask = SHADE[v.mask]; d.inkEye = v.mask === 'cream'; } if (v.limb) { d.limb = SHADE[v.limb]; d.hands = d.limb; d.feet ??= d.limb; }
  if ([5, 13].includes(s.c) && v.mask !== 'cream') d.lightEye = 1;
  if (v.glasses) d.glasses = 1; if (v.arm || v.tail === 'fan') d.wings = v.arm ? col.c : undefined;
  if (s.kind === 'ゴリラ') { d.gorilla = 1; d.ears = ''; d.wide = 1.2; delete d.lightEye; }
  if (v.pat) d[v.pat] = { spots: 0x6b4022, mane: 0x8c4420, wool: 0xfaf1e4, spikes: 0x6f4a34, shell: 0x2f7a45, stripes: s.c === 5 ? 0xfaf0e0 : 0x35333d }[v.pat];
  return d;
}
const toCode = s => 'HFC1.' + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(cleanSel(s))))).replace(/=+$/, '');
function fromCode(t) { const m = String(t).match(/HFC1\.([A-Za-z0-9+/]+)/); if (!m) return null; try { return cleanSel(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m[1]), c => c.charCodeAt(0))))); } catch { return null; } }
const Made = {
  all() { try { const a = JSON.parse(localStorage.getItem('hvo-made')); return Array.isArray(a) ? a.filter(x => /^m\d+$/.test(x?.id)).map(x => ({ id: x.id, sel: cleanSel(x.sel) })) : []; } catch { return []; } },
  save(a) { try { localStorage.setItem('hvo-made', JSON.stringify(a)); return true; } catch { return false; } },
  put(sel, id) { const a = this.all(), o = a.find(x => x.id === id); if (o) o.sel = sel; else a.push({ id: id = 'm' + (1 + Math.max(0, ...a.map(x => +x.id.slice(1)))), sel }); return this.save(a) ? id : null; },
};
Made.all().forEach((m, k) => CHARS.push(selToChar(m.sel, m.id, k)));
