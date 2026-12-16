# private/drone-gakka

ドローン部の学習アプリ「ドローン二等 学科トレーニング」の配信物。`/drone-gakka/` で、HFS にログインした人だけに配信する（server.js）。
講習動画（YouTube 限定公開）へのリンクを含むので `public/` には置かない。

- 元のソースと問題データは別フォルダ `drone-gakka-app`（`app/src/` ＋ `data/`）
- 更新手順: `python3 app/build.py` → `app/dist/hfs/` の `index.html`・`data.json`・`quickref.html`（試験直前クイックリファレンス） をここへ上書きコピー → PR
- 学習記録は `GET/PUT /api/haruka/drone-gakka/progress`（ADR 061）。教則のページ画像は公開版 https://hiikun-bot.github.io/drone-gakka/kyosoku/ から読む
