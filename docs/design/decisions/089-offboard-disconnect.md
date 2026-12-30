# ADR 089: やめた人のつながりは、自動で全部外す

- 日付: 2026-12-30
- 状態: 採用

## 背景
Chatwork・Google・パスキーなど、本人の許可や鍵を HFS が預かる機能が増えた。退職にしてもこれらは残り、ログイン中の画面も最長 7 日使えたままだった（ログインの入口だけが `is_active` を見ていた）。さとるさん指示「つながり系・接続系は、HARUKA FILM をやめたときに自動的に接続解除するように」。

## 決定
- 退職ボタン（`POST /members/:id/deactivate`）と、メンバー編集で在籍を外したときに、`utils/member-offboard.js` の `disconnectMembers()` を通す。外すもの: `user_oauth_tokens`（Chatwork・Google の全用途）／`user_passkeys`／`office_push_subscriptions`／`sales_mail_delegates`（頼んだ側・頼まれた側）／`mindmap_macs`／Google カレンダー（`member_working_hours_profile` の許可の列だけ空にする）。
- **ログイン中の画面**は `auth.js` の `deserializeUser` が止める。`is_active=false` ならログインしていない扱い。
- **見回り**（`workers/offboard-sweeper.js`・起動 2 分後と 6 時間ごと）が、外しきれなかった分・DB を直接直した分・鍵の更新と重なって戻った分を拾う。
- 1 か所の失敗で退職そのものは止めない。画面には「外せなかったつながりがある」と出す。
- **復帰しても自動では戻さない**。本人がつなぎ直す。
- 会社のつながり（銀行 API・Slack ワークスペース）は、つないだ人がやめても残す。
- **新しい「つなぐ」機能を足すときは、`CONNECTIONS` に 1 行足す。**

## 限界
- 消すのは HFS が預かっている鍵。Google・Chatwork 側の「許可したアプリ」の一覧からは消えない（鍵が無いので HFS からは使えない）。
- Chatwork の部屋、Slack、Drive フォルダの共有からは外れない。これまでどおり手で外す。
