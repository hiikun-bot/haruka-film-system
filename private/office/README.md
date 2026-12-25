# HARUKA バーチャルオフィス（配信用）
中身は別フォルダ haruka-virtual-office で組み立てて、ここに書き出す。直接は直さない。
書き出し: python3 -I tools/make-public.py --hfs <このフォルダ>
ログインした人だけに配信（server.js の /office）。名前とニックネームは /auth/me から読む。
