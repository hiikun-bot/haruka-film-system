/* 動物の名前 → 部品の組み合わせ。形: 呼び名(、区切り。最初が表示名) | 体の色,顔の色 | 部品=値 …
   色は下の COLOR_WORDS の英字。ここに1行足せば、作れる動物が増える。 */
const COLOR_WORDS = { gold: [0, 'きいろっぽいちゃ', '金', 'きん'], orange: [1, 'おれんじ', '橙'], brown: [2, 'ちゃいろ', '茶'], white: [3, 'しろ', '白', 'くりーむ'], gray: [4, 'ぐれー', 'はいいろ', '灰'], black: [5, 'くろ', '黒'], pink: [6, 'ぴんく', 'ももいろ'], red: [7, 'あか', '赤'], yellow: [8, 'きいろ', '黄'], lime: [9, 'きみどり', '黄緑'], green: [10, 'みどり', '緑'], teal: [11, 'あおみどり', 'てぃーる'], blue: [12, 'みずいろ', 'あお', '青', '水色'], navy: [13, 'こん', '紺'], purple: [14, 'むらさき', '紫'], beige: [15, 'べーじゅ'], peach: [16, 'うすぴんく', 'はだいろ'] };
const ANIMALS = `
パンダ、ジャイアントパンダ|white,white|ears=round mask=dark limb=dark tail=ball cm=105
レッサーパンダ|orange,white|ears=round mask=cream limb=dark tail=ring cm=82
犬、いぬ、わんこ|gold,white|ears=round tail=thick
柴犬、しばいぬ、しば|orange,white|ears=point tail=curl
プードル、トイプードル|brown,beige|ears=sheep pat=wool tail=ball
ダルメシアン|white,white|ears=round pat=spots limb= tail=long
猫、ねこ、にゃんこ|gray,white|ears=point tail=long
三毛猫、みけねこ|white,white|ears=point pat=spots tail=long
黒猫、くろねこ|black,gray|ears=point tail=long
うさぎ、兎、ラビット|white,white|ears=long tail=ball
熊、くま、ヒグマ|brown,beige|ears=round tail=ball cm=112
白熊、しろくま、ホッキョクグマ|white,white|ears=round tail=ball cm=115
コアラ|gray,white|ears=koala tail=none
ライオン|gold,beige|ears=round pat=mane tail=tuft cm=110
虎、とら、タイガー|orange,white|ears=round pat=stripes tail=long cm=108
豹、ひょう、ヒョウ、チーター、ジャガー|gold,white|ears=round pat=spots tail=long
狼、おおかみ|gray,white|ears=point tail=bushy
狐、きつね|orange,white|ears=point limb=dark tail=bushy
たぬき、狸|brown,beige|ears=round mask=dark limb=dark tail=bushy
アライグマ、あらいぐま|gray,white|ears=round mask=dark limb=dark tail=ring
カワウソ、ラッコ|brown,beige|ears=round tail=thick
ビーバー|brown,beige|ears=round tail=flat
りす、栗鼠|orange,white|ears=point tail=bushy cm=66
シマリス、しまりす|brown,white|ears=round pat=stripes tail=bushy cm=66
ハムスター|gold,white|ears=round tail=ball cm=65
ねずみ、鼠、マウス|gray,white|ears=round tail=long cm=65
モルモット、カピバラ|brown,beige|ears=round tail=none
ハリネズミ、はりねずみ、ヤマアラシ|beige,white|ears=round pat=spikes tail=none cm=70
モグラ、もぐら|brown,beige|ears= face=pig tail=ball cm=68
フェレット、イタチ、オコジョ|beige,white|ears=round mask=brown limb=brown tail=thick
象、ぞう|gray,white|ears=elephant face=trunk tail=tuft cm=118
キリン、きりん|yellow,beige|ears=sheep deco=horns pat=spots tail=tuft cm=120
カバ、かば|purple,peach|ears=round face=snout tail=ball cm=115
サイ、さい|gray,gray|ears=point deco=horn face=snout tail=tuft cm=115
しまうま、シマウマ|white,black|ears=point pat=stripes limb=dark tail=tuft
馬、うま、ポニー|brown,beige|ears=point face=snout limb=dark tail=bushy cm=110
ユニコーン|white,white|ears=point deco=horn tail=bushy cm=108
牛、うし|white,peach|ears=sheep deco=horns face=snout pat=spots tail=tuft cm=112
豚、ぶた、こぶた|peach,pink|ears=point face=pig tail=curl
いのしし、猪|brown,beige|ears=point face=pig pat=stripes tail=tuft
羊、ひつじ|white,beige|ears=sheep pat=wool limb=brown tail=ball
ヤギ、やぎ|white,white|ears=sheep deco=horns tail=ball
アルパカ|beige,white|ears=point pat=wool tail=ball cm=108
鹿、しか、トナカイ|brown,white|ears=sheep deco=antler tail=ball cm=108
猿、さる、チンパンジー|brown,peach|ears=round tail=long
ゴリラ|black,gray|ears= tail=none cm=118
ナマケモノ、なまけもの|beige,white|ears= mask=brown tail=none
カンガルー|orange,beige|ears=long tail=thick cm=108
スカンク|black,white|ears=round pat=stripes tail=bushy
コウモリ、こうもり|purple,white|ears=point arm=wings tail=none cm=70
モモンガ、ムササビ|beige,white|ears=round limb=brown tail=ring cm=68
ペンギン|navy,white|ears= face=beak arm=wings tail=none cm=78
フクロウ、ふくろう、ミミズク|brown,beige|ears=point face=beak arm=wings tail=ball
鷲、わし、鷹、たか、イーグル|brown,white|ears= face=beak arm=wings tail=ball
ひよこ|yellow,yellow|ears= face=beak arm=wings tail=none cm=65
鶏、にわとり、ニワトリ|white,white|ears= deco=comb face=beak arm=wings tail=ball
アヒル、あひる、カモ|white,white|ears= face=beak arm=wings tail=ball
フラミンゴ|pink,peach|ears= face=beak arm=wings tail=ball cm=106
オウム、インコ|green,yellow|ears= deco=comb face=beak arm=wings tail=thick
クジャク、くじゃく|blue,white|ears= face=beak arm=wings tail=fan cm=103
カラス、からす|black,gray|ears= face=beak arm=wings tail=ball
鳥、とり、小鳥、スズメ|brown,white|ears= face=beak arm=wings tail=ball cm=68
カエル、かえる、蛙|green,white|ears= face=snout tail=none cm=72
亀、かめ|lime,lime|ears= face=plain pat=shell tail=ball cm=75
カメレオン、イグアナ|green,lime|ears= face=snout tail=spiral cm=80
ワニ、わに|green,lime|ears= face=snout pat=spikes tail=thick cm=108
恐竜、きょうりゅう|green,lime|ears= face=snout pat=spikes tail=thick cm=116
龍、りゅう、ドラゴン|red,yellow|ears=point deco=antler face=snout pat=spikes arm=wings tail=thick cm=118
イルカ、いるか|blue,white|ears= face=snout tail=fluke
クジラ、くじら、鯨|navy,white|ears= deco=spout face=snout tail=fluke cm=120
サメ、さめ、鮫、シャチ|gray,white|ears= face=snout tail=fluke cm=110
アザラシ、あざらし、アシカ|white,white|ears= pat=spots tail=fluke cm=72
金魚、きんぎょ、魚、さかな|orange,yellow|ears= face=plain tail=fluke cm=66
蜂、はち、ミツバチ|yellow,yellow|ears= deco=horns face=plain pat=stripes arm=wings tail=none cm=65
`.trim().split('\n').map(l => { const [n, c, p] = l.split('|'), names = n.split('、'); return { name: names[0], names, colors: c.split(','), set: p.split(' ').map(x => x.split('=')) }; });
const kana = s => String(s).normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96)).replace(/\s/g, '');
const ANIMAL_KEYS = ANIMALS.flatMap(a => a.names.map(n => [kana(n), a, n])).sort((x, y) => y[0].length - x[0].length);
/* 文章の中の言葉 → 部品。「赤い服」「カメラを持った」「ベレー帽」など。[部品, 値, 言葉…] */
const WORDS = [['deco', 'beret', 'べれー'], ['deco', 'knit', 'にっと帽', 'にっときゃっぷ'], ['deco', 'cap', 'きゃっぷ', '帽子', 'ぼうし'], ['deco', 'goggles', 'ごーぐる'], ['deco', 'phones', 'へっどほん', 'へっどふぉん'],
  ['neck', 'bow', '蝶ねくたい', 'りぼん'], ['neck', 'tie', 'ねくたい'], ['neck', 'hood', 'ふーど', 'ぱーかー'], ['neck', 'scarf', 'まふらー'], ['arm', 'wings', 'つばさ', '翼', '羽'],
  ['hold', 'mega', 'めがほん'], ['hold', 'clap', 'かちんこ'], ['hold', 'camera', 'かめら'], ['hold', 'laptop', 'ぱそこん', 'のーとpc'], ['hold', 'tablet', 'ぺんたぶ', 'たぶれっと'], ['hold', 'phone', 'すまほ'], ['hold', 'book', '本を', '読書'], ['hold', 'bulb', '電球'], ['hold', 'gear', '歯車'], ['hold', 'wheel', '色相環'], ['hold', 'remote', 'どろーん', '送信機'], ['hold', 'bag', '鞄', 'かばん', 'ばっぐ'], ['hold', 'glass', '虫眼鏡', 'むしめがね'], ['hold', 'chart', 'ぐらふ'],
  ['pat', 'spots', 'ぶち', '水玉'], ['pat', 'stripes', 'しま模様', 'しましま'], ['pat', 'wool', 'もこもこ'], ['pat', 'spikes', 'とげとげ']];
/* 「ピンクのパンダ」→ パンダの原型＋体はピンク。知らない動物なら null */
function summon(text, keep) {
  let t = kana(text); const hit = ANIMAL_KEYS.find(([k]) => t.includes(k)); if (!hit) return null;
  const [k, a, said] = hit, s = { ...newSel(), name: keep.name, role: keep.role, phrase: keep.phrase, coat: keep.coat, accent: keep.accent, neck: keep.neck, hold: keep.hold }; t = t.replace(k, '');
  s.c = COLOR_WORDS[a.colors[0]][0]; s.f = COLOR_WORDS[a.colors[1]][0]; s.kind = said;
  for (const [key, v] of a.set) if (key === 'cm') s.cm = +v; else { const o = PARTS.find(x => x[0] === key)[2].findIndex(x => x[0] === v); if (o >= 0) s[key] = o; }
  const list = Object.values(COLOR_WORDS).flatMap(([i, ...w]) => w.map(x => [kana(x), i])).sort((x, y) => y[0].length - x[0].length);
  for (const [w, i] of list) { const m = t.match(new RegExp(w + '(い|の|色の|いろの)?(服|ふく|じゃけっと|上着)')); if (m) { s.coat = i; t = t.replace(m[0], ''); break; } } // 服の色を先に取り、残りの色を体の色にする
  for (const [key, v, ...w] of WORDS) { const x = w.find(x => t.includes(x)); if (!x) continue; const o = PARTS.find(p => p[0] === key)[2].findIndex(p => p[0] === v); if (o >= 0) s[key] = o; const m = t.match(new RegExp(`(${list.map(l => l[0]).join('|')})?(い|の)?` + x)); if (m[1] && ['deco', 'neck'].includes(key)) s.accent = list.find(l => l[0] === m[1])[1]; t = t.replace(m[0], ''); }
  if (/大きい|おおきい|大きな|でかい/.test(t)) s.cm = Math.min(120, s.cm + 18); if (/小さい|ちいさい|小さな|ちび/.test(t)) s.cm = Math.max(65, s.cm - 18);
  const words = Object.values(COLOR_WORDS).flatMap(([i, ...w]) => w.map(x => [kana(x), i])).sort((x, y) => y[0].length - x[0].length), cw = words.filter(([w]) => t.includes(w)).sort((x, y) => t.indexOf(x[0]) - t.indexOf(y[0]) || y[0].length - x[0].length)[0]; if (cw) s.c = cw[1];
  if (/めがね|眼鏡|さんぐらす/.test(t)) s.glasses = 1; return s;
}
