/* HARUKA FILM の28体（01〜26 は設定画 00_設定一覧.txt から。27 のカバは 2026-12-25、28 のゴリラは 2026-12-27 に要望で追加）。設定と、立体の組み立て。
   1体は「頭・胴・左右の腕・左右の足・しっぽ」の7つに分け、それぞれ1つの形にまとめて軽くしている。 */
const C = {
  navy: 0x2a3a66, teal: 0x1f8580, cream: 0xf8e8d0, yellow: 0xffcb1f, pink: 0xf7938f, ink: 0x2b2230,
  brown: 0x8a5432, dark: 0x3a3a44, white: 0xffffff, mouth: 0xa8322f, tongue: 0xf0706a,
};

/* zone: 席のある部屋 / home: [x, z] 席の位置 / say: 話しかけたときの一言 */
const CHARS = [
  { id: '01', animal: 'ライオン', name: 'レオ', role: '代表', cm: 110, trait: '豪快', skill: '決断', item: 'メガホン', phrase: 'みんなでいこう！', zone: 'meet', home: [-0.81, -9.22],
    say: '迷ったら、まず声をかけてくれ。決めるのは得意なんだ！', c: 0xe9a24b, f: 0xf9d9a5, coat: C.teal, neck: ['tie', C.navy], ears: 'round', tail: 'tuft', mane: 0x8c4420, hold: 'mega' },
  { id: '02', animal: 'オオカミ', name: 'ロイ', role: 'プロデューサー', cm: 100, trait: '冷静', skill: '進行管理', item: 'カチンコ', phrase: 'いい流れだね', zone: 'meet', home: [-7.5, -10.76],
    say: '予定と今の位置、いつもならべて見ているよ。', c: 0x9a98a6, f: 0xf6ebdf, coat: C.navy, neck: ['scarf', C.teal], ears: 'point', hat: ['beret', C.navy], tail: 'bushy', hold: 'clap' },
  { id: '03', animal: 'キツネ', name: 'コウ', role: '戦略コンサルタント', cm: 92, trait: '好奇心旺盛', skill: '仮説づくり', item: '作戦ボード', phrase: 'ここが鍵だね', zone: 'meet', home: [7.57, -10.79],
    say: '「なぜだろう？」から始めると、作戦が見えてくるんだ。', c: 0xe5782f, f: 0xf8e9da, coat: C.navy, neck: ['scarf', C.teal], ears: 'point', hat: ['cap', C.teal], tail: 'bushy', hold: 'board' },
  { id: '04', animal: 'ゾウ', name: 'ゾノ', role: '経営管理', cm: 115, trait: '慎重', skill: '予算管理', item: '電卓', phrase: '数字を見よう', zone: 'meet', home: [11.36, -16],
    say: 'あわてなくて大丈夫。ひとつずつ計算しよう。', c: 0xa9a7b2, coat: C.navy, neck: ['bow', C.teal], ears: 'elephant', tail: 'thin', trunk: 1, legs: C.teal, hold: 'calc' },
  { id: '05', animal: 'ビーバー', name: 'ビル', role: '組織づくり', cm: 84, trait: '世話好き', skill: '仕組みづくり', item: '積み木', phrase: '一つずつ積もう', zone: 'meet', home: [-11.37, -15.95],
    say: '困ったことは仕組みに変えると、次から楽になるよ。', c: 0xa9612c, f: 0xe9b27a, coat: C.navy, neck: ['hood', C.cream], ears: 'round', hat: ['knit', C.teal], tail: 'flat', teeth: 1, hold: 'blocks' },
  { id: '06', animal: 'チーター', name: 'ハヤテ', role: 'ショート動画編集', cm: 90, trait: '活発', skill: 'テンポ調整', item: 'スマホ', phrase: '最初の一秒！', zone: 'edit', home: [-24.5, -20],
    say: '最初の一秒で「おっ」と思わせたら、こっちのものさ！', c: 0xf0b95a, f: 0xfbe8c8, coat: C.navy, neck: ['hood', C.teal], ears: 'round', hat: ['knit', C.teal], tail: 'long', spots: 0x6b4022, hold: 'phone' },
  { id: '07', animal: 'カメ', name: 'トワ', role: '長尺動画編集', cm: 75, trait: '辛抱強い', skill: '構成整理', item: 'ノートPC', phrase: 'じっくりいこう', zone: 'edit', home: [-19.5, -20],
    say: '長い動画ほど、道すじが大事。のんびり整えていくよ。', c: 0xb5c94c, coat: C.navy, neck: ['scarf', C.teal], hat: ['beret', C.teal], glasses: 1, shell: 0x2f7a45, tail: 'none', hold: 'laptop' },
  { id: '08', animal: 'アライグマ', name: 'ライ', role: 'マルチクリエイター', cm: 85, trait: '器用', skill: '撮影', item: 'カメラ', phrase: 'まかせて！', zone: 'shoot', home: [20.2, -16],
    say: '撮るのも編むのも好き。いい光が来たら声をかけてね。', c: 0xa3764c, f: 0xf6e4cd, coat: C.navy, neck: ['hood', C.cream], ears: 'round', hat: ['cap', C.teal], tail: 'ring', mask: 0x4d3325, hold: 'camera' },
  { id: '09', animal: 'ペンギン', name: 'ペタ', role: 'モーションデザイン', cm: 78, trait: '陽気', skill: '動きの演出', item: 'ペンタブ', phrase: '動かしてみよう', zone: 'edit', home: [-24.5, -8.4],
    say: '止まっているものを見ると、ついゆらしたくなるんだ！', c: 0x2c3a63, f: 0xfcefe0, coat: C.teal, neck: ['hood', C.cream], phones: C.dark, beak: C.yellow, wings: 0x2c3a63, feet: C.yellow, tail: 'none', bigface: 1, hold: 'tablet' },
  { id: '10', animal: 'ワシ', name: 'ソラ', role: 'ドローン撮影', cm: 98, trait: '大胆', skill: '空撮', item: 'ドローンと送信機', phrase: '空から見よう', zone: 'drone', home: [13, 19],
    say: '今日の風はどうかな。飛ばす前の点検は絶対に省かないよ。', c: 0xfaf0e0, body: 0x6b4128, coat: C.teal, neck: ['fluff', 0xfaf0e0], hat: ['aviator', 0x5a3826], beak: C.yellow, wings: 0x6b4128, feet: C.yellow, tail: 'feather', hold: 'remote' },
  { id: '11', animal: 'カメレオン', name: 'イロ', role: '映像の色調整', cm: 80, trait: '繊細', skill: '色合わせ', item: '色相環', phrase: 'この色だ！', zone: 'edit', home: [-19.5, -8.4],
    say: '同じ青でも、朝の青と夕方の青はちがうんだよ。', c: 0x55b98a, coat: C.navy, neck: ['bow', C.teal], hat: ['beret', C.navy], tail: 'spiral', crest: 0xf5d23a, hold: 'wheel' },
  { id: '12', animal: 'クジャク', name: 'アオ', role: 'ブランドデザイン', cm: 103, trait: '華やか', skill: 'ロゴ制作', item: 'ロゴ見本', phrase: 'らしさを出そう', zone: 'design', home: [-24.5, 1.8],
    say: 'きれいなだけじゃなくて、「その人らしい」がいいよね。', c: 0x4a93d3, f: 0xfcefe0, coat: C.navy, neck: ['bow', C.teal], hat: ['beret', C.teal], beak: C.yellow, wings: 0x7db8ea, feet: C.yellow, tail: 'fan', plume: 1, hold: 'logo' },
  { id: '13', animal: 'ユニコーン', name: 'ルナ', role: 'クリエイティブディレクター', cm: 108, trait: '夢見がち', skill: '演出', item: '絵コンテ', phrase: '夢を描こう', zone: 'design', home: [-19.5, 1.8],
    say: '頭の中の景色を、まずは絵コンテに下ろしてみよう。', c: 0xfdf3e8, body: 0xa57fce, coat: C.navy, neck: ['scarf', C.teal], ears: 'point', hat: ['beret', C.teal], horn: 1, hair: 0xa57fce, tail: 'hair', hold: 'story' },
  { id: '14', animal: 'ハムスター', name: 'ムギ', role: 'サムネイル制作', cm: 65, trait: '直感的', skill: '文字配置', item: 'ペンタブ', phrase: '目にとまるね', zone: 'design', home: [-24.5, 7.6],
    say: '小さくしても読める？ そこがサムネイルの勝負どころ！', c: 0xe2a05a, f: 0xfcebd6, coat: C.navy, neck: ['hood', C.cream], ears: 'round', hat: ['beret', C.teal], tail: 'ball', teeth: 1, hold: 'tablet' },
  { id: '15', animal: 'イルカ', name: 'ナギ', role: '企画・アイデア', cm: 88, trait: '楽観的', skill: '発想', item: '電球', phrase: 'ひらめいた！', zone: 'cafe', home: [-3.6, -0.6],
    say: 'カフェにいると、アイデアがぷかぷか浮かんでくるんだ。', c: 0x4f9bd6, f: 0xfcefe0, coat: C.navy, neck: ['scarf', C.teal], hat: ['goggles', C.teal], snout: 1, fin: 1, tail: 'fluke', hold: 'bulb' },
  { id: '16', animal: 'フラミンゴ', name: 'モモ', role: 'SNSデザイン', cm: 106, trait: '社交的', skill: '投稿デザイン', item: 'スマホ', phrase: 'シェアしよう', zone: 'design', home: [-19.5, 7.6],
    say: 'うれしいことは、みんなに見せたくなるでしょ？', c: 0xf58d92, coat: C.navy, neck: ['bow', C.teal], hat: ['cap', C.teal], beak: 0x33303a, beakBase: C.cream, wings: 0xf58d92, feet: C.teal, tail: 'feather', hold: 'phone' },
  { id: '17', animal: 'コアラ', name: 'ココ', role: '秘書', cm: 74, trait: '穏やか', skill: '日程調整', item: '手帳', phrase: '予定ばっちり', zone: 'desk', home: [-1.3, 9.6],
    say: 'いらっしゃいませ。今日はどなたに会いにいらしたんですか？', c: 0xb3a8a6, f: 0xe8dcd6, coat: C.navy, neck: ['bow', C.teal], ears: 'koala', hat: ['beret', C.teal], bignose: 1, tail: 'none', hold: 'note' },
  { id: '18', animal: 'アザラシ', name: 'シズク', role: 'カスタマーサポート', cm: 72, trait: '聞き上手', skill: '相談対応', item: 'ヘッドセット', phrase: '聞かせてね', zone: 'desk', home: [1.3, 9.6],
    say: 'うまく言えなくても大丈夫。ゆっくりでいいですよ。', c: 0xe9e4dc, f: 0xfdf8f0, coat: C.navy, neck: ['scarf', C.teal], phones: C.dark, mic: 1, spots: 0xa9a6a6, tail: 'fluke', hold: null },
  { id: '19', animal: '柴犬', name: 'コタ', role: '営業', cm: 88, trait: '人懐っこい', skill: '提案', item: '名刺と鞄', phrase: '会いに行こう', zone: 'desk', home: [5.2, 12.6],
    say: 'はじめまして！ 名刺より先に、しっぽが動いちゃうんだ。', c: 0xe39a45, f: 0xfcebd6, coat: C.navy, neck: ['tie', C.teal], ears: 'point', hat: ['cap', C.teal], tail: 'curl', hold: 'bag' },
  { id: '20', animal: 'ひつじ', name: 'メイ', role: '新人教育', cm: 82, trait: '優しい', skill: '教え方', item: '教科書', phrase: '一緒にやろう', zone: 'cafe', home: [3.6, -0.6],
    say: 'はじめてのことは、となりで一緒にやれば怖くないよ。', c: 0xfbe9d6, body: 0xfaf1e4, coat: C.navy, neck: ['scarf', C.teal], ears: 'sheep', hat: ['beret', C.teal], wool: 0xfaf1e4, feet: 0x6d4a36, hands: 0x6d4a36, tail: 'ball', hold: 'book' },
  { id: '21', animal: 'ハリネズミ', name: 'ハリー', role: '品質チェック', cm: 70, trait: '几帳面', skill: '校正', item: '虫眼鏡とチェック表', phrase: 'もう一度確認！', zone: 'cafe', home: [6.4, 4.4],
    say: '公開ボタンの前に、もう一度だけ見せてくれる？', c: 0xf6e0c4, coat: C.navy, neck: ['scarf', C.teal], ears: 'round', spikes: 0x6f4a34, tail: 'none', hold: 'glass' },
  { id: '22', animal: 'タコ', name: 'ハチ', role: 'システムエンジニア', cm: 76, trait: '研究熱心', skill: 'プログラミング', item: 'PCとレンチ', phrase: '動いたよ！', zone: 'lab', home: [19.5, 1.8],
    say: '手が8本あっても、キーボードは1台で足りるんだ。', c: 0xf08070, coat: C.navy, neck: ['none'], hat: ['goggles', C.teal], octo: 1, tail: 'none', hold: 'wrench' },
  { id: '23', animal: 'フクロウ', name: 'フク', role: 'AIコンサルタント', cm: 86, trait: '思慮深い', skill: 'AI活用', item: 'ロボット', phrase: '試してみよう', zone: 'lab', home: [24.5, 1.8],
    say: '相棒のロボットに何を任せるか。考えるのはそこからだよ。', c: 0xa8703f, f: 0xf8e3c4, coat: C.navy, neck: ['scarf', C.teal], hat: ['beret', C.teal], glasses: 1, beak: C.yellow, wings: 0x6f4527, feet: C.yellow, tail: 'feather', bigface: 1, hold: null },
  { id: '24', animal: 'モモンガ', name: 'モカ', role: '業務自動化', cm: 68, trait: '機敏', skill: '作業の効率化', item: '歯車', phrase: 'ひとっ飛び！', zone: 'lab', home: [19.5, 7.6],
    say: 'くり返しの作業を見つけたら教えて。ひとっ飛びで片づけるよ！', c: 0xb98a5e, f: 0xfcebd6, coat: C.navy, neck: ['none'], ears: 'round', hat: ['goggles', C.teal], membrane: 0xf4dcbc, tail: 'ring', hold: 'gear' },
  { id: '25', animal: 'クジラ', name: 'カイ', role: 'データ分析', cm: 120, trait: 'おおらか', skill: '傾向分析', item: 'グラフ', phrase: '深く潜ろう', zone: 'lab', home: [24.5, 7.6],
    say: '数字の海は深いけれど、底にはちゃんと理由があるんだよ。', c: 0x4662ad, f: 0xfcefe0, coat: C.navy, neck: ['bow', C.teal], hat: ['beret', C.navy], snout: 1, spout: 1, tail: 'fluke', wide: 1.18, hold: 'chart' },
  { id: '26', animal: 'カワウソ', name: 'リク', role: 'ムードメーカー', cm: 90, trait: '明るい', skill: '仲間集め', item: 'メガホン', phrase: '光を当てよう！', zone: 'cafe', home: [0, 5.4],
    say: 'ひとりだと小さな光でも、集まるとすごく明るいんだ！', c: 0x8f5530, f: 0xf7d8b4, coat: C.teal, neck: ['scarf', C.yellow], ears: 'round', bolt: 1, tail: 'thick', hold: 'mega' },
  { id: '27', animal: 'カバ', name: 'ポポ', role: '音声・BGM', cm: 112, trait: 'のんびり', skill: '音づくり', item: 'ヘッドホン', phrase: 'ゆったりいこう', zone: 'shoot', home: [24, -15.6],
    say: '大きな口は、大きな声で「いいね！」って言うためにあるんだよ。', c: 0x9c8fb0, f: 0xe3b3bd, coat: C.navy, neck: ['scarf', C.teal], hippo: 1, phones: C.dark, tail: 'thin', wide: 1.16, hold: 'note' },
  { id: '28', animal: 'ゴリラ', name: 'ゴウ', role: '現場の応援団長', cm: 118, trait: '心やさしい', skill: 'はげます', item: 'ノートPC', phrase: 'どんと来い！', zone: 'desk', home: [4.6, 12.4],
    say: '力持ちだけど、いちばん得意なのは話を聞くことなんだ。', c: 0x4a4855, f: 0x9b8f98, coat: C.teal, neck: ['bow', C.yellow], gorilla: 1, tail: 'none', wide: 1.2, hold: 'laptop' },
];

/* ---- 形をまとめる袋 ---- */
class Bag {
  constructor() { this.p = []; this.n = []; this.u = []; this.c = []; this.i = []; this.base = new THREE.Matrix4(); }
  add(geo, color, pos = [0, 0, 0], rot = [0, 0, 0], scale = 1) {
    const s = Array.isArray(scale) ? scale : [scale, scale, scale];
    const m = new THREE.Matrix4().compose(new THREE.Vector3(...pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)), new THREE.Vector3(...s)).premultiply(this.base);
    const g = geo.clone().applyMatrix4(m), off = this.p.length / 3, k = new THREE.Color(color);
    const cnt = g.attributes.position.count;
    for (const v of g.attributes.position.array) this.p.push(v);
    for (const v of g.attributes.normal.array) this.n.push(v);
    for (const v of g.attributes.uv.array) this.u.push(v);
    for (let a = 0; a < cnt; a++) this.c.push(k.r, k.g, k.b);
    if (g.index) for (const v of g.index.array) this.i.push(v + off); else for (let a = 0; a < cnt; a++) this.i.push(a + off);
    g.dispose(); return this;
  }
  mesh(mat, shadow = true) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3)); g.setIndex(this.i);
    const m = new THREE.Mesh(g, mat); m.castShadow = m.receiveShadow = shadow; return m;
  }
}

/* ---- よく使う形 ---- */
const G = {
  ball: new THREE.SphereGeometry(1, 20, 14), lowball: new THREE.SphereGeometry(1, 10, 8),
  bowl: new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
  dome: new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2),
  box: new THREE.BoxGeometry(1, 1, 1), cyl: new THREE.CylinderGeometry(1, 1, 1, 20), cone: new THREE.ConeGeometry(1, 1, 16), lowcone: new THREE.ConeGeometry(1, 1, 7),
  smile: new THREE.TorusGeometry(.08, .019, 6, 12, Math.PI), coat: new THREE.CylinderGeometry(.27, .43, .52, 22, 1),
};
const ring = (r, t, arc = Math.PI * 2) => new THREE.TorusGeometry(r, t, 8, 24, arc);
const tube = (pts, r, seg = 14) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p))), seg, r, 8);
function extrude(pts, d) {
  const s = new THREE.Shape(); pts.forEach((p, i) => i ? s.lineTo(...p) : s.moveTo(...p));
  const g = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: true, bevelSize: d * .35, bevelThickness: d * .35, bevelSegments: 2 }); g.translate(0, 0, -d / 2); return g;
}
const starPts = (n, R, r) => Array.from({ length: n * 2 }, (_, i) => { const a = Math.PI / 2 + i * Math.PI / n, q = i % 2 ? r : R; return [Math.cos(a) * q, Math.sin(a) * q]; });
const STAR = extrude(starPts(5, 1, .5), .35);
const GEAR = extrude(Array.from({ length: 32 }, (_, i) => { const a = i / 32 * Math.PI * 2, q = i % 4 < 2 ? 1 : .74; return [Math.cos(a) * q, Math.sin(a) * q]; }), .3);
const BOLT = extrude([[.3, 1], [-.55, -.1], [-.05, -.1], [-.3, -1], [.55, .2], [.08, .2]], .3);

/* ---- 1体を組み立てる ---- */
function buildChar(d, mat) {
  const root = new THREE.Group(), lean = new THREE.Group(); root.add(lean);
  const bodyC = d.body ?? d.c, B = Math.PI / 2;
  const H = new Bag(), T = new Bag(), AL = new Bag(), AR = new Bag(), LL = new Bag(), LR = new Bag(), Z = new Bag();

  /* 頭 */
  const ell = [[0, 0, 0, .605, .54, .53]];
  H.add(G.ball, d.c, [0, 0, 0], [0, 0, 0], [.605, .54, .53]);
  const patch = (c, x, y, z, a, b, k) => { ell.push([x, y, z, a, b, k]); H.add(G.ball, c, [x, y, z], [0, 0, 0], [a, b, k]); };
  if (d.f) {
    if (d.bigface) { patch(d.f, -.17, -.02, .13, .33, .36, .43); patch(d.f, .17, -.02, .13, .33, .36, .43); }
    else if (d.gorilla) { patch(d.f, -.18, .07, .17, .25, .23, .39); patch(d.f, .18, .07, .17, .25, .23, .39); patch(d.f, 0, -.23, .24, .4, .25, .38); } // 目のまわりがハート形、口もとは大きくまるい
    else if (d.hippo) patch(d.f, 0, -.23, .25, .5, .27, .43);
    else if (d.snout) patch(d.f, 0, -.24, .16, .47, .25, .46);
    else if (d.beak) patch(d.f, 0, -.13, .11, .46, .33, .45);
    else patch(d.f, 0, -.18, .27, .35, .23, .31);
  }
  const surf = (x, y) => Math.max(...ell.map(([a, b, c, i, j, k]) => { const q = 1 - ((x - a) / i) ** 2 - ((y - b) / j) ** 2; return q > 0 ? c + k * Math.sqrt(q) : -9; }));
  const S = [-1, 1];
  if (d.mask) for (const s of S) H.add(G.ball, d.mask, [s * .23, .04, surf(s * .23, .04) - .035], [0, s * .42, s * .3], [.2, .13, .06]);
  const off = d.mask ? .035 : .008, eyeC = d.lightEye || (d.mask && !d.inkEye) ? 0xfff3e2 : C.ink;
  for (const s of S) {
    H.add(G.smile, eyeC, [s * .225, .05, surf(s * .225, .09) + off], [-.12, s * .42, 0], [1, 1.05, 1]);
    H.add(G.ball, C.pink, [s * .385, -.1, surf(s * .385, -.1) - .012], [0, s * .75, 0], [.085, .06, .03]);
  }
  if (d.beak) {
    if (d.beakBase) H.add(G.cone, d.beakBase, [0, -.07, .6], [B, 0, 0], [.13, .2, .12]).add(G.ball, d.beak, [0, -.13, .7], [.5, 0, 0], [.085, .1, .11]).add(G.cone, d.beak, [0, -.23, .72], [Math.PI, 0, 0], [.07, .16, .07]);
    else H.add(G.cone, d.beak, [0, -.05, .62], [B + .12, 0, 0], [.13, .2, .085]).add(G.bowl, C.mouth, [0, -.09, .545], [.3, 0, 0], [.1, .11, .07]).add(G.bowl, d.beak, [0, -.13, .54], [.3, 0, 0], [.095, .095, .075]);
  } else {
    const mz = surf(0, -.2);
    if (d.gorilla) for (const s of S) H.add(G.ball, d.f, [s * .075, -.06, surf(s * .075, -.06) - .015], [0, s * .3, 0], [.085, .062, .05]).add(G.ball, C.ink, [s * .07, -.072, surf(s * .07, -.072) + .025], [0, s * .3, 0], [.034, .026, .018]);
    if (!d.trunk && !d.hippo && !d.gorilla) H.add(G.ball, d.bignose ? 0x3b3138 : 0x3a2420, [0, d.bignose ? -.04 : -.06, surf(0, -.06) + (d.snout ? -.2 : .005)], [0, 0, 0], d.bignose ? [.095, .145, .07] : [.062, .043, .04]);
    if (d.hippo) { // 大きな鼻づら：上に鼻の穴、横に広い口、下から出た歯
      for (const s of S) H.add(G.ball, 0x7d5266, [s * .15, -.035, surf(s * .15, -.035) - .004], [-.7, s * .2, 0], [.05, .036, .022]).add(G.ball, C.white, [s * .13, -.285, surf(s * .13, -.285) + .012], [.3, 0, 0], [.034, .05, .026]);
      H.add(G.bowl, C.mouth, [0, -.16, mz - .022], [.3, 0, 0], [.23, .19, .05]).add(G.bowl, C.tongue, [0, -.24, mz - .02], [.38, 0, 0], [.13, .095, .052]);
    } else H.add(G.bowl, C.mouth, [0, -.17, mz - .012], [.35, 0, 0], [.125, .16, .045]).add(G.bowl, C.tongue, [0, -.235, mz - .012], [.42, 0, 0], [.08, .085, .05]);
    if (d.teeth) H.add(G.box, C.white, [0, -.2, mz + .02], [.1, 0, 0], [.1, .075, .03]);
    if (!d.trunk && !d.snout && !d.hippo && !d.gorilla && !d.bignose && !d.octo && !d.shell && !d.horn && !d.wool && d.tail !== 'spiral')
      for (const s of S) for (const k of [0, 1]) H.add(G.box, 0x4b332a, [s * .43, -.17 - k * .075, surf(s * .43, -.17 - k * .075) + .012], [0, s * .85, s * (-.12 + k * .28)], [.13, .016, .016]);
  }
  if (d.trunk) H.add(tube([[0, -.04, .46], [0, -.12, .7], [.05, -.1, .88], [.1, .06, .98]], .095), d.c).add(G.ball, d.c, [.1, .07, .98], [0, 0, 0], [.1, .085, .095]);
  /* 耳 */
  const inner = 0xf3b09a;
  for (const s of S) {
    if (d.ears === 'round') H.add(G.ball, d.limb ?? d.c, [s * .44, .36, 0], [0, 0, 0], [.16, .16, .09]).add(G.ball, inner, [s * .445, .355, .06], [0, 0, 0], [.095, .095, .05]);
    if (d.ears === 'point') H.add(G.cone, d.limb ?? d.c, [s * .38, .5, 0], [0, 0, -s * .32], [.18, .4, .11]).add(G.cone, inner, [s * .375, .47, .07], [0, 0, -s * .32], [.1, .27, .06]);
    if (d.ears === 'long') H.add(G.ball, d.limb ?? d.c, [s * .24, .82, -.03], [0, 0, -s * .16], [.13, .42, .09]).add(G.ball, inner, [s * .245, .82, .035], [0, 0, -s * .16], [.07, .31, .05]);
    if (d.ears === 'koala') H.add(G.ball, d.c, [s * .6, .22, -.04], [0, s * .3, 0], [.27, .27, .13]).add(G.ball, d.f ?? inner, [s * .61, .21, .05], [0, s * .3, 0], [.18, .18, .08]);
    if (d.ears === 'sheep') H.add(G.ball, d.c, [s * .66, .03, .05], [0, 0, -s * .35], [.2, .09, .08]).add(G.ball, inner, [s * .67, .02, .1], [0, 0, -s * .35], [.13, .05, .05]);
    if (d.ears === 'elephant') H.add(G.ball, d.c, [s * .72, .03, -.08], [0, s * .25, 0], [.36, .42, .08]).add(G.ball, inner, [s * .73, .01, -.01], [0, s * .25, 0], [.25, .31, .05]);
  }
  if (d.gorilla) { for (const s of S) H.add(G.ball, d.f, [s * .6, .05, .02], [0, s * .3, 0], [.09, .12, .07]).add(G.ball, d.c, [s * .2, .23, surf(s * .2, .2) - .045], [.1, 0, -s * .1], [.21, .045, .07]); H.add(G.ball, d.c, [0, .3, -.06], [0, 0, 0], [.47, .33, .46]); } // 横の小さな耳・眉のでっぱり・高い頭
  if (d.hippo) for (const s of S) H.add(G.ball, d.c, [s * .33, .5, .02], [0, 0, -s * .5], [.1, .13, .07]).add(G.ball, inner, [s * .335, .5, .07], [0, 0, -s * .5], [.055, .08, .035]);
  /* 頭まわりの特徴 */
  if (d.mane) for (let r = 0; r < 3; r++) for (let i = 0; i < 13; i++) { const a = i / 13 * Math.PI * 2 + r * .24, R = .6 - r * .1; H.add(G.lowball, r % 2 ? 0x9c5028 : d.mane, [Math.cos(a) * R * 1.05, Math.sin(a) * R, -.02 - r * .2], [0, 0, a], [.21, .14, .19]); }
  if (d.wool) { for (let i = 0; i < 15; i++) { const a = i / 14 * Math.PI * 1.16 - .25; H.add(G.lowball, d.wool, [Math.cos(a) * .56, Math.sin(a) * .5 + .02, .1], [0, 0, 0], .16); } for (let i = 0; i < 26; i++) { const y = 1 - i / 25 * 1.6, r = Math.sqrt(Math.max(0, 1 - y * y)), a = Math.PI + (i * 2.4 % Math.PI); H.add(G.lowball, d.wool, [Math.cos(a) * r * .54, y * .5, Math.sin(a) * r * .48], [0, 0, 0], .19); } }
  if (d.spikes) for (const [bag, cy, sc, n] of [[H, 0, 1, 90], [T, .55, .82, 60]]) for (let i = 0; i < n; i++) {
    const y = 1 - (i + .5) / n * 2, r = Math.sqrt(1 - y * y), a = i * 2.39996, v = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
    if (v.z > (y > .62 ? .42 : .02)) continue;
    const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v));
    bag.add(G.lowcone, i % 3 ? d.spikes : 0x8a6246, [v.x * .62 * sc, v.y * .56 * sc + cy, v.z * .54 * sc], [e.x, e.y, e.z], [.095, .34, .095]);
  }
  if (d.horn) H.add(G.cone, C.yellow, [.02, .74, .17], [.18, 0, 0], [.085, .42, .085]);
  if (d.hair) for (const [x, y, z, r] of [[-.5, .22, .05, .2], [-.6, .0, -.05, .2], [-.6, -.24, -.08, .19], [-.52, -.46, -.06, .16], [.5, .2, -.08, .18], [.56, -.04, -.14, .18], [-.2, .34, .36, .13], [0, .3, -.4, .28], [0, -.02, -.5, .28], [-.06, -.34, -.5, .26], [.05, -.62, -.44, .22], [-.04, -.86, -.4, .17]]) H.add(G.lowball, r > .19 ? d.hair : 0xb994dc, [x, y, z], [0, 0, 0], r);
  if (d.spots) for (const [x, y] of [[-.14, .34], [.13, .36], [0, .25], [-.38, .22], [.38, .22]]) H.add(G.ball, d.spots, [x, y, surf(x, y) - .012], [-y * 1.2, x * 1.4, 0], [.05, .042, .022]);
  if (d.spots) for (let i = 0; i < 12; i++) { const a = Math.PI + (i + .5) / 12 * Math.PI, y = [.2, -.05, -.28][i % 3], r = Math.sqrt(1 - (y / .54) ** 2); H.add(G.ball, d.spots, [Math.cos(a) * r * .6, y, Math.sin(a) * r * .525], [0, 0, 0], .06); }
  if (d.stripes) {
    for (const [x, h] of [[-.15, .09], [0, .13], [.15, .09]]) H.add(G.ball, d.stripes, [x, .36, surf(x, .36) - .02], [-.85, 0, x * 1.2], [.032, h, .03]);
    for (const s of S) for (const k of [0, 1, 2]) { const y = .16 - k * .16, x = .52, z = .53 * Math.sqrt(1 - (x / .605) ** 2 - (y / .54) ** 2); H.add(G.ball, d.stripes, [s * x, y, z - .01], [0, s * 1.05, 0], [.1, .03, .03]); }
    for (const y of [.3, .08, -.14, -.34]) { const r = Math.sqrt(1 - (y / .54) ** 2); H.add(ring(.53, .03, Math.PI * .7), d.stripes, [0, y, 0], [Math.PI / 2, 0, Math.PI * 1.15], [r * 1.12, r * .985, 1]); }
  }
  if (d.pig) H.add(G.cyl, 0xf08f92, [0, -.06, surf(0, -.06) + .03], [B, 0, 0], [.14, .12, .105]).add(G.ball, 0xa8484f, [-.05, -.06, surf(0, -.06) + .09], [0, 0, 0], [.024, .036, .012]).add(G.ball, 0xa8484f, [.05, -.06, surf(0, -.06) + .09], [0, 0, 0], [.024, .036, .012]);
  if (d.horns) for (const s of S) H.add(G.cone, 0xf3dfb8, [s * .2, .58, .05], [.1, 0, -s * .3], [.06, .26, .06]);
  if (d.antler) for (const s of S) H.add(tube([[s * .18, .46, 0], [s * .28, .72, 0], [s * .44, .92, 0]], .036), 0x7a5237).add(tube([[s * .27, .68, 0], [s * .2, .84, .03], [s * .2, .96, .03]], .03), 0x7a5237);
  if (d.comb) for (const [z, r] of [[.2, .1], [.05, .13], [-.1, .1]]) H.add(G.ball, 0xd9463e, [0, .56 - Math.abs(z - .05) * .25, z], [0, 0, 0], [.055, r, .1]);
  if (d.crest) for (let i = 0; i < 4; i++) H.add(G.lowcone, d.crest, [(i - 1.5) * .2, .25 - Math.abs(i - 1.5) * .05, surf((i - 1.5) * .2, .25) - .03], [-.5, 0, Math.PI], [.07, .15, .03]);
  if (d.bolt) H.add(BOLT, C.yellow, [.02, .37, .42], [-.75, 0, -.2], .19);
  if (d.fin) T.add(G.cone, d.c, [0, .68, -.4], [-.9, 0, 0], [.07, .3, .16]);
  if (d.spout) for (const s of [-1, 0, 1]) H.add(tube([[.12, .5, -.05], [.12 + s * .04, .72, -.05], [.12 + s * .2, .82 - Math.abs(s) * .04, -.05], [.12 + s * .3, .7 + (s ? 0 : .22), -.05]], .035), 0x86d3ee);
  if (d.plume) for (let i = -2; i <= 2; i++) H.add(tube([[i * .03, .5, 0], [i * .09, .72, 0], [i * .12, .86 - Math.abs(i) * .03, 0]], .012, 5), C.cream).add(G.lowball, 0x2757a5, [i * .12, .88 - Math.abs(i) * .03, 0], [0, 0, 0], .05);
  if (d.glasses) { for (const s of S) H.add(ring(.155, .02), d.lightEye ? C.yellow : C.ink, [s * .2, .06, surf(s * .2, .06) + .045], [0, s * .25, 0]); H.add(G.box, d.lightEye ? C.yellow : C.ink, [0, .08, surf(0, .08) + .05], [0, 0, 0], [.1, .024, .024]); }
  if (d.phones) { H.add(ring(.6, .045, Math.PI), d.phones, [0, .04, 0]); for (const s of S) H.add(G.cyl, d.phones, [s * .6, 0, 0], [0, 0, B], [.19, .13, .19]).add(G.cyl, C.teal, [s * .67, 0, 0], [0, 0, B], [.14, .04, .14]).add(STAR, C.yellow, [s * .7, 0, 0], [0, s * B, 0], .075); if (d.mic) H.add(tube([[-.62, -.12, .05], [-.52, -.32, .34], [-.25, -.31, .5]], .02), d.phones).add(G.ball, d.phones, [-.23, -.31, .51], [0, 0, 0], .05); }
  /* 帽子 */
  if (d.hat) {
    const [k, c] = d.hat;
    if (k === 'beret') H.add(G.ball, c, [.07, .47, -.05], [-.1, 0, -.2], [.46, .17, .43]).add(ring(.36, .045), c, [.03, .4, -.02], [B - .1, .2, 0]).add(G.cyl, c, [.12, .65, -.05], [0, 0, -.2], [.025, .09, .025]);
    if (k === 'knit') H.add(G.dome, c, [0, .22, -.04], [-.12, 0, 0], [.53, .42, .5]).add(ring(.5, .065), c, [0, .25, -.03], [B - .12, 0, 0]).add(G.lowball, C.cream, [0, .68, -.1], [0, 0, 0], .11);
    if (k === 'cap') H.add(G.dome, c, [0, .24, -.04], [-.14, 0, 0], [.53, .4, .5]).add(G.ball, c, [0, .3, .47], [.25, 0, 0], [.33, .04, .22]).add(G.lowball, c, [0, .64, -.08], [0, 0, 0], .05);
    if (k === 'aviator') H.add(G.dome, c, [0, .14, -.05], [-.3, 0, 0], [.59, .47, .55]);
    if (k === 'goggles') H.add(G.dome, c, [0, .21, -.05], [-.18, 0, 0], [.55, .42, .52]);
    if (k === 'aviator' || k === 'goggles') for (const s of S) H.add(G.cyl, 0xb58a5a, [s * .17, .4, .42], [B - .55, 0, -s * .3], [.15, .08, .13]).add(G.cyl, 0x7fc4e8, [s * .17, .418, .452], [B - .55, 0, -s * .3], [.11, .08, .095]);
  }

  /* 胴 */
  const w = d.wide ?? 1;
  T.add(G.ball, d.octo ? d.c : d.legs ?? bodyC, [0, .42, 0], [0, 0, 0], [.38 * w, .25, .34 * w]);
  T.add(G.coat, d.coat, [0, .64, 0], [0, 0, 0], [w, 1, .86 * w]).add(ring(.43, .04), C.cream, [0, .38, 0], [B, 0, 0], [w, .86 * w, 1]);
  const fz = y => (.43 - (y - .38) / .52 * .16) * .86 * w, tilt = -.26;
  T.add(G.box, C.cream, [0, .63, fz(.63) - .002], [tilt, 0, 0], [.075, .5, .03]);
  for (const y of [.5, .66]) T.add(G.ball, C.yellow, [-.075, y, fz(y) + .008], [0, 0, 0], [.032, .032, .02]);
  T.add(STAR, C.yellow, [.18 * w, .68, fz(.68) * Math.sqrt(1 - .3) + .035], [tilt, .5, 0], .078);
  for (const s of S) T.add(G.box, d.coat === C.teal ? C.navy : C.teal, [s * .22 * w, .47, fz(.47) * .86 + .01], [tilt, s * .55, 0], [.13, .075, .02]);
  const [nk, nc] = d.neck;
  if (nk === 'scarf') T.add(ring(.27, .09), nc, [0, .87, 0], [B, 0, 0], [1.08, .95, 1]).add(G.box, nc, [-.13, .7, fz(.7) + .035], [tilt, -.2, .1], [.13, .3, .05]).add(G.box, C.cream, [-.145, .62, fz(.62) + .05], [tilt, -.2, .1], [.135, .025, .045]);
  if (nk === 'hood') T.add(ring(.29, .085), nc, [0, .87, -.02], [B - .1, 0, 0], [1.06, .98, 1]);
  if (nk === 'fluff') for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; T.add(G.lowball, nc, [Math.cos(a) * .3, .84, Math.sin(a) * .27], [0, 0, 0], [.13, .15, .13]); }
  if (nk === 'bow') { for (const s of S) T.add(G.ball, nc, [s * .1, .83, fz(.83) + .05], [0, 0, s * .2], [.1, .075, .045]); T.add(G.ball, nc, [0, .83, fz(.83) + .07], [0, 0, 0], .04); }
  if (nk === 'tie') T.add(G.box, nc, [0, .67, fz(.67) + .025], [tilt, 0, 0], [.085, .3, .025]).add(G.ball, nc, [0, .83, fz(.83) + .03], [0, 0, 0], [.055, .045, .04]);
  if (d.shell) { T.add(G.ball, d.shell, [0, .62, -.27], [0, 0, 0], [.46, .45, .25]).add(ring(.44, .05), 0x9bb84a, [0, .62, -.24]); for (const [x, y] of [[0, 0], [.22, .13], [-.22, .13], [.22, -.13], [-.22, -.13], [0, .26], [0, -.26]]) T.add(G.lowball, 0x3f9258, [x, .62 + y, -.27 - .25 * Math.sqrt(1 - (x / .46) ** 2 - (y / .45) ** 2)], [0, 0, 0], [.1, .1, .03]); }

  /* 腕（肩が中心）。羽の子はつばさ */
  const hand = d.hands ?? bodyC;
  for (const [bag, s] of [[AL, 1], [AR, -1]]) {
    if (d.wings) { bag.add(G.ball, d.wings, [0, -.2, 0], [0, 0, 0], [.1, .28, .15]); for (const k of [-1, 0, 1]) bag.add(G.ball, d.wings, [0, -.38 + Math.abs(k) * .03, k * .09], [k * -.3, 0, 0], [.06, .15, .06]); }
    else {
      bag.add(G.ball, d.octo || d.membrane ? bodyC : d.coat, [0, -.15, 0], [0, 0, 0], [.115, .21, .115]);
      if (!d.octo && !d.membrane) bag.add(ring(.082, .032), C.cream, [0, -.29, 0], [B, 0, 0]);
      bag.add(G.ball, hand, [0, -.37, 0], [0, 0, 0], [.1, .105, .1]);
      if (d.membrane) bag.add(G.ball, d.membrane, [-s * .1, -.24, -.03], [0, 0, 0], [.17, .24, .025]);
    }
  }
  /* 足 */
  const foot = d.feet ?? d.legs ?? bodyC;
  if (d.octo) for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2 + .39; T.add(G.ball, d.c, [Math.cos(a) * .36, .15, Math.sin(a) * .34], [0, -a, .1], [.2, .13, .13]).add(G.lowball, C.cream, [Math.cos(a) * .53, .17, Math.sin(a) * .51], [0, 0, 0], .042); }
  else for (const bag of [LL, LR]) bag.add(G.ball, d.legs ?? d.limb ?? bodyC, [0, -.04, 0], [0, 0, 0], [.14, .17, .14]).add(G.ball, foot, [0, -.16, .05], [0, 0, 0], [.145, .085, .19]);

  /* しっぽ（付け根が中心、うしろは -z） */
  const t = d.tail, tc = bodyC;
  if (t === 'tuft') Z.add(tube([[0, 0, 0], [.12, -.02, -.2], [.32, .1, -.3], [.42, .3, -.26]], .04), tc).add(G.ball, d.mane ?? 0x5a3826, [.43, .36, -.25], [0, 0, -.2], [.11, .15, .11]);
  if (t === 'thin') Z.add(tube([[0, 0, 0], [.05, -.05, -.18], [.18, -.12, -.24]], .025), tc).add(G.ball, 0x77757f, [.2, -.14, -.25], [0, 0, 0], .06);
  if (t === 'long') { Z.add(tube([[0, 0, 0], [.12, -.04, -.24], [.36, .08, -.34], [.44, .34, -.3]], .06), tc).add(G.ball, d.spots ?? d.stripes ?? tc, [.44, .38, -.29], [0, 0, 0], .075); if (d.spots || d.stripes) for (const p of [[.12, .03, -.26], [.3, .08, -.36]]) Z.add(G.ball, d.spots ?? d.stripes, p, [0, 0, 0], d.stripes ? .068 : .045); }
  if (t === 'bushy') Z.add(G.ball, tc, [.22, .06, -.26], [.3, .5, -.7], [.17, .36, .17]).add(G.ball, C.cream, [.43, .3, -.38], [.3, .5, -.7], [.12, .15, .12]);
  if (t === 'thick') Z.add(tube([[0, -.02, 0], [.14, -.1, -.24], [.34, -.06, -.4], [.5, .06, -.44]], .12), tc).add(G.ball, tc, [.5, .06, -.44], [0, 0, 0], .118);
  if (t === 'curl') Z.add(ring(.13, .09, Math.PI * 1.7), tc, [.05, .14, -.16], [0, B - .4, 0]).add(G.ball, C.cream, [.05, .14, -.16], [0, 0, 0], .1);
  if (t === 'ball') Z.add(G.ball, bodyC, [0, 0, -.06], [0, 0, 0], .11);
  if (t === 'ring') for (let i = 0; i < 7; i++) { const a = i / 6; Z.add(G.ball, i % 2 ? (d.mask ?? 0x7a5237) : tc, [.1 + a * .42, -.04 + a * a * .5, -.14 - Math.sin(a * 2.6) * .2], [0, 0, 0], .115 + Math.sin(a * Math.PI) * .06); }
  if (t === 'flat') Z.add(G.ball, 0x6b3d22, [.12, .04, -.32], [1.05, 0, -.3], [.21, .36, .055]);
  if (t === 'spiral') { const P = []; for (let i = 0; i <= 26; i++) { const a = i / 26 * Math.PI * 4, r = .25 - i / 26 * .2; P.push([.12 + Math.sin(a) * r * .5, .16 - Math.cos(a) * r, -.24 - Math.sin(a) * r]); } Z.add(tube([[0, 0, .02], [.05, -.08, -.12], ...P], .062, 60), tc); }
  if (t === 'fluke') { Z.add(tube([[0, -.06, .05], [0, -.12, -.2], [0, .02, -.42]], .11), tc); for (const s of S) Z.add(G.ball, tc, [s * .15, .08, -.47], [.5, s * .5, s * .35], [.2, .05, .11]); }
  if (t === 'feather') for (const k of [-1, 0, 1]) Z.add(G.ball, d.wings, [k * .1, -.02, -.14], [.9, k * .4, 0], [.08, .05, .2]);
  if (t === 'hair') for (const [x, y, z, r] of [[.05, 0, -.1, .14], [.14, -.05, -.24, .16], [.26, -.1, -.32, .15], [.36, -.06, -.34, .1]]) Z.add(G.lowball, d.hair, [x, y, z], [0, 0, 0], r);
  if (t === 'fan') for (const [n, R, k] of [[11, .98, 1], [8, .68, .8]]) for (let i = 0; i < n; i++) { const a = (i / (n - 1) - .5) * Math.PI * 1.22, x = Math.sin(a) * R, y = .16 + Math.cos(a) * R, z = -.1 - (1 - k) * -.18; Z.add(G.ball, i % 2 ? 0x1f8a6d : 0x2a9c7a, [x * .72, .16 + (y - .16) * .72, z], [0, 0, -a], [.14 * k, .4 * k, .035]).add(G.ball, C.yellow, [x, y, z + .03], [0, 0, -a], [.095 * k, .115 * k, .025]).add(G.ball, 0x2757a5, [x, y - .01, z + .05], [0, 0, -a], [.055 * k, .07 * k, .022]); }

  /* 持ちもの（右手） */
  const slab = (c, w, h, cc) => { AR.add(G.box, c, [.02, -.36, .2], [-.25, 0, 0], [w, h, .035]); AR.add(G.box, cc, [.02, -.355, .222], [-.25, 0, 0], [w * .84, h * .8, .02]); };
  const dot = (geo, c, x, y, s) => AR.add(geo, c, [.02 + x, -.355 + y, .24 - y * .25], [-.25, 0, 0], s);
  switch (d.hold) {
    case 'mega': AR.add(new THREE.CylinderGeometry(.2, .06, .34, 18, 1, true), C.yellow, [0, -.38, .3], [B, 0, 0]).add(ring(.2, .025), d.id === '01' ? C.white : 0xffdf66, [0, -.38, .47]).add(new THREE.CircleGeometry(.17, 18), 0x9a7410, [0, -.38, .36]).add(G.cyl, d.id === '01' ? C.dark : 0xe0a80e, [0, -.38, .1], [B, 0, 0], [.07, .09, .07]); break;
    case 'clap': slab(C.dark, .38, .26, 0x4a4a56); for (let i = 0; i < 4; i++) dot(G.box, i % 2 ? C.dark : C.white, -.14 + i * .095, .17, [.09, .06, .04]); break;
    case 'board': slab(0xa66a35, .36, .42, C.white); dot(G.box, C.teal, -.03, .06, [.2, .02, .01]); dot(G.box, C.teal, -.06, -.02, [.13, .02, .01]); dot(STAR, C.yellow, .08, -.09, .05); break;
    case 'calc': slab(0x55565f, .24, .32, 0x6d6e78); dot(G.box, 0x9fdcc8, 0, .09, [.17, .06, .02]); for (let i = 0; i < 9; i++) dot(G.box, i === 8 ? C.yellow : C.white, (i % 3 - 1) * .06, .01 - Math.floor(i / 3) * .055, [.04, .035, .02]); break;
    case 'blocks': AR.add(G.box, C.teal, [0, -.42, .16], [0, .2, 0], .15).add(G.box, 0xe8b678, [.01, -.27, .16], [0, -.2, 0], .14).add(G.lowcone, C.yellow, [0, -.13, .16], [0, 0, 0], [.1, .14, .1]); break;
    case 'phone': slab(C.dark, .16, .29, d.id === '16' ? 0xff8fa0 : 0x58b7e8); dot(d.id === '16' ? G.ball : G.lowcone, C.white, 0, 0, d.id === '16' ? [.04, .04, .01] : [.04, .06, .01]); break;
    case 'laptop': case 'wrench': AR.add(G.box, 0x7b7f8c, [.05, -.42, .22], [0, 0, 0], [.4, .03, .27]).add(G.box, 0x7b7f8c, [.05, -.28, .36], [.2, 0, 0], [.4, .28, .025]).add(STAR, C.yellow, [.05, -.28, .385], [.2, 0, 0], .05);
      if (d.hold === 'wrench') AL.add(G.box, 0x9aa0ab, [0, -.4, .16], [.9, 0, 0], [.05, .32, .035]).add(ring(.07, .03, 4.6), 0x9aa0ab, [0, -.28, .3], [.9, 0, 2.3]); break;
    case 'camera': AR.add(G.box, C.dark, [0, -.32, .18], [0, 0, 0], [.19, .2, .34]).add(G.cyl, 0x1f1f26, [0, -.32, .4], [B, 0, 0], [.085, .13, .085]).add(G.cyl, 0x6db4dd, [0, -.32, .467], [B, 0, 0], [.06, .01, .06]).add(G.box, C.dark, [0, -.17, .15], [0, 0, 0], [.05, .06, .26]); break;
    case 'tablet': slab(C.dark, .38, .28, d.id === '14' ? 0x6cc3ee : 0x2f3b74); dot(STAR, C.yellow, .02, 0, .07); break;
    case 'remote': AR.add(G.box, C.dark, [.1, -.38, .2], [.4, 0, 0], [.3, .07, .19]); for (const s of S) AR.add(G.cyl, 0x24242b, [.1 + s * .09, -.32, .22], [0, 0, 0], [.02, .08, .02]).add(G.cyl, 0x24242b, [.1 + s * .13, -.27, .11], [-.4, 0, 0], [.013, .2, .013]); break;
    case 'wheel': ['#e8453c', '#f2902c', '#f7d336', '#59b85a', '#35a7b8', '#3f66c4', '#8a55b8', '#dd5c9a'].forEach((c, i) => AR.add(new THREE.CylinderGeometry(.2, .2, .035, 5, 1, false, i * Math.PI / 4, Math.PI / 4), c, [0, -.36, .2], [B, 0, 0])); AR.add(G.cyl, C.dark, [0, -.36, .2], [B, 0, 0], [.065, .05, .065]); break;
    case 'logo': slab(C.dark, .36, .3, C.white); dot(STAR, C.yellow, 0, .03, .075); dot(G.box, C.navy, -.07, -.08, [.07, .04, .01]); dot(G.box, C.teal, .05, -.08, [.07, .04, .01]); break;
    case 'story': slab(0xc79a5b, .33, .42, 0xfffaf0); for (let i = 0; i < 3; i++) { dot(G.box, 0xb8b0c4, -.05, .1 - i * .1, [.13, .07, .01]); dot(G.box, 0x8a8598, .08, .1 - i * .1, [.07, .012, .01]); } break;
    case 'bulb': AR.add(G.ball, 0xffe36b, [0, -.24, .16], [0, 0, 0], [.13, .14, .13]).add(G.cyl, 0x9a8d78, [0, -.4, .16], [0, 0, 0], [.055, .1, .055]); break;
    case 'note': slab(C.teal, .27, .33, 0x24706c); dot(G.ball, C.yellow, .11, 0, [.03, .03, .01]); break;
    case 'bag': AR.add(G.box, 0x5b3a28, [0, -.55, .02], [0, 0, 0], [.13, .25, .36]).add(ring(.08, .018, Math.PI), 0x3e271b, [0, -.43, .02], [0, B, 0]); AL.add(G.box, C.white, [0, -.42, .1], [0, 0, 0], [.17, .1, .015]).add(STAR, C.yellow, [0, -.42, .112], [0, 0, 0], .03); break;
    case 'book': for (const s of S) AR.add(G.box, C.navy, [.04 + s * .115, -.34, .2], [-.35, s * -.35, 0], [.23, .29, .03]); AR.add(STAR, C.yellow, [.155, -.34, .235], [-.35, -.35, 0], .045); break;
    case 'glass': AR.add(ring(.12, .025), 0xd69a3a, [0, -.22, .18]).add(G.cyl, 0xbfe4f2, [0, -.22, .18], [B, 0, 0], [.11, .012, .11]).add(G.cyl, 0x5b3a28, [0, -.42, .18], [0, 0, 0], [.028, .18, .028]); break;
    case 'gear': AR.add(GEAR, C.teal, [0, -.34, .2], [0, 0, 0], .18).add(G.cyl, C.navy, [0, -.34, .2], [B, 0, 0], [.055, .075, .055]).add(GEAR, C.yellow, [.21, -.48, .2], [0, 0, .2], .12); break;
    case 'chart': slab(C.dark, .4, .31, 0x26355e); [.06, .1, .15, .2].forEach((h, i) => dot(G.box, [0x55c4cf, 0x7fd48c, 0xffcb1f, 0xff9d5c][i], -.12 + i * .08, -.1 + h / 2, [.05, h, .01])); break;
  }

  const part = (bag, x, y, z) => { const g = new THREE.Group(); g.position.set(x, y, z); if (bag.p.length) g.add(bag.mesh(mat)); lean.add(g); return g; };
  const r = {
    root, lean, d, body: part(T, 0, 0, 0), head: part(H, 0, 1.3, .02),
    armL: part(AL, .3 * w, .82, .02), armR: part(AR, -.3 * w, .82, .02),
    legL: part(LL, .17, .25, 0), legR: part(LR, -.17, .25, 0), tail: part(Z, 0, .44, -.3 * w),
  };
  root.scale.setScalar(.62 + d.cm / 190);
  r.height = 1.95 * root.scale.y + (d.spout || d.plume || d.horn || d.antler || d.ears === 'long' ? .5 : 0);
  return r;
}

/* 動き。pose: idle / walk / work / wave / bow / cheer / think */
function animate(r, pose, t, dt) {
  const s = Math.sin, k = Math.min(1, dt * 12), to = (o, a, v) => { o[a] += (v - o[a]) * k; };
  let ax = 0, az = .42, bx = 0, bz = -.42, lx = 0, rx = 0, lean = 0, hop = 0, hx = 0, hz = s(t * 1.3) * .03, sway = s(t * 3) * .18;
  if (pose === 'walk') { const w = s(t * 11); ax = w * .8; bx = -w * .8; lx = -w * .75; rx = w * .75; hop = Math.abs(s(t * 11)) * .07; lean = .07; hz = s(t * 11) * .04; sway = w * .35; }
  if (pose === 'work') { ax = -1 + s(t * 9) * .16; bx = -1 + s(t * 9 + 2) * .12; az = .12; bz = -.12; hx = .08 + s(t * 1.7) * .04; }
  if (pose === 'wave') { az = 2.55 + s(t * 11) * .32; hz = -.12; hop = Math.abs(s(t * 5.5)) * .04; sway = s(t * 12) * .5; }
  if (pose === 'bow') { lean = .62; hx = .3; az = .1; bz = -.1; ax = bx = -.5; }
  if (pose === 'cheer') { az = 2.6 + s(t * 14) * .15; bz = -2.6 - s(t * 14) * .15; hop = Math.abs(s(t * 7)) * .32; sway = s(t * 14) * .5; hx = -.12; }
  if (pose === 'think') { bx = -2.05; bz = .42; hz = .2 + s(t * 1.5) * .04; hx = -.1; }
  if (pose === 'idle') { ax = s(t * 1.8) * .05; bx = -.35; }
  if (pose === 'pat') { bx = -1.75 + s(t * 15) * .4; bz = .15; ax = -.1; lean = .13; hz = .12; sway = s(t * 12) * .5; } // となりの人の肩を、とんとん
  if (pose === 'nap') { // 離席中：ぺたんとすわって、すやすや。ときどき、こっくり
    const n = Math.max(0, s(t * .75)) ** 6; ax = bx = -.5; az = .2; bz = -.2; lx = rx = -1.45; if (!(r.seatT > 0)) hop = -.17; lean = .05 + s(t * 1.5) * .025; hx = .3 + s(t * 1.5) * .05 + n * .3; hz = .17; sway = s(t * 1.5) * .06;
  }
  if (pose === 'jolt') { const j = Math.exp(-(r.bt ?? 0) * 2.6); hop = Math.abs(s((r.bt ?? 0) * 9)) * .4 * j; az = .42 + 1.3 * j; bz = -az; hx = -.2 * j; } // たたかれて、ぴくっ
  // ボタンを押したときの、大げさなリアクション。r.bt＝始めてからの秒数
  let lz = 0, spin = 0, sq = 0; const b = r.bt ?? 0;
  if (pose === 'wave!') { const w = s(b * 10); az = 2.5 + w * .75; bz = -.9; hop = Math.abs(s(b * 5)) * .42; lz = w * .2; hz = -w * .22; sway = w * .9; sq = -.1 * Math.abs(s(b * 5)); }
  if (pose === 'bow!') { const d = b < 1.7 ? s(Math.min(1, b / .45) * 1.57) * (b > 1.25 ? Math.max(0, 1 - (b - 1.25) / .4) : 1) : s(Math.min(1, (b - 1.7) / .4) * 1.57) * (b > 2.9 ? Math.max(0, 1 - (b - 2.9) / .5) : 1); lean = 1.2 * d; hx = .4 * d; ax = bx = .5 * d; az = .25; bz = -.25; }
  if (pose === 'cheer!') { const j = Math.abs(s(b * 4.4)); az = 2.75 + s(b * 16) * .22; bz = -az; hop = j * 1.15; sq = j < .3 ? .16 : -.1; hx = -.25; sway = s(b * 14) * .9; spin = b > .71 && b < 1.43 ? (1 - Math.cos((b - .71) / .72 * 3.1416)) * 3.1416 : 0; lx = -.5 * j; rx = .5 * j; }
  if (pose === 'think!') { bx = -2.15; bz = .5; ax = -.7; az = -.25; const w = s(b * 2.6); hz = w * .42; lz = w * .16; hx = -.18; hop = Math.max(0, s(b * 5.2)) * .06; }
  // 席にすわる：ぴょんと跳んで、椅子の上に、すとん。r.seatT＝席に着いてからの秒数（0 なら立っている）
  if (r.seatT > 0) { const j = Math.min(1, r.seatT / .55), up = Math.sin(j * 3.1416); lx = rx = -1.4 * j; hop = hop * .5 + (r.seatH ?? .3) * j + up * .85; if (j < 1) { az = .42 + 1.7 * up; bz = -az; } else if (pose === 'idle') { ax = -.75 + s(t * 1.8) * .05; bx = -.75; az = .16; bz = -.16; } if (r.seatT > .5 && r.seatT < .72) sq = .2; }
  if (r.air > 0) { const up = Math.sin(r.air * 3.1416); hop = r.seatH * r.air + up * .6; az = .42 + 1.9 * up; bz = -az; lx = rx = -1.2 * r.air; lean = 0; } // ソファへ、ぴょんと跳び乗る・おりる
  to(r.lean.rotation, 'z', lz); r.lean.rotation.y = spin; const q = r.lean.scale; to(q, 'y', 1 - sq); to(q, 'x', 1 + sq * .6); q.z = q.x;
  to(r.armL.rotation, 'x', ax); to(r.armL.rotation, 'z', az); to(r.armR.rotation, 'x', bx); to(r.armR.rotation, 'z', bz);
  to(r.legL.rotation, 'x', lx); to(r.legR.rotation, 'x', rx); to(r.lean.rotation, 'x', lean); to(r.lean.position, 'y', hop);
  to(r.head.rotation, 'x', hx); to(r.head.rotation, 'z', hz); to(r.tail.rotation, 'y', sway);
  r.body.scale.y = pose === 'nap' ? 1 + s(t * 1.5) * .03 : 1 + s(t * 2.2) * .012;
}
