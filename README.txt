いいね引き出し iPhone版（見るだけ版） v1.0
==========================================

PCの拡張機能「いいね引き出し」で書き出したJSONを、iPhoneで見るためのページです。
データはiPhoneの中（Safariの保存領域）にだけ保存され、どこにも送信しません。

■ 置き方（GitHub Pages・無料）
1. GitHub にログインして、右上の「＋」→「New repository」
   - Repository name：好きな名前（例：iine-viewer）
   - Public のままでOK（※この中身は「画面」だけで、あなたのデータは入りません）
   - 「Create repository」
2. 「uploading an existing file」を押して、このフォルダの中身を全部ドラッグして「Commit changes」
     index.html / manifest.webmanifest / sw.js / icon-180.png / icon-192.png / icon-512.png
   ※ 書き出したJSONファイルは絶対にアップロードしないでください（公開されてしまいます）
3. リポジトリの「Settings」→ 左の「Pages」
   - Source：Deploy from a branch
   - Branch：main ／ (root) → 「Save」
4. 1〜2分待つと、上に「https://ユーザー名.github.io/iine-viewer/」のURLが出ます

■ iPhoneに入れる
1. iPhoneの Safari で上のURLを開く
2. 共有ボタン（□↑）→「ホーム画面に追加」
   → アプリのようにアイコンから開けます

■ データを入れる・更新する
1. PCの拡張機能の一覧画面で「⋯」→「JSONに書き出し」
2. そのファイルを iPhone に送る（AirDrop・iCloud Drive・Discord など）
   Discordで送った場合は、ファイルを長押し→「共有」→「"ファイル"に保存」
3. iPhone版の「JSONを読み込む」（または右上「⋯」→「JSONを読み込む」）でそのファイルを選ぶ
   → 新しいファイルを読み込むたびに、中身が入れ替わります

■ できること
・いいね／作品タブ、検索、種類・視聴済み・フォルダでの絞り込み、並び替え・シャッフル
・タップでYouTube（アプリ）や販売ページを開く
・投稿の画像をスワイプで見る（左右スワイプで前後、下にスワイプで閉じる）
・作品カードの「🔎 探す」で Google・とらのあな を検索
・チェックやメモの変更はできません（PCで変更して書き出し直してください）

■ 注意
・ホーム画面のアプリと Safari は保存場所が別なので、JSONは「ホーム画面から開いた方」で読み込んでください
・iPhoneの「設定」で Safari の履歴とWebサイトデータを消すと、読み込んだデータも消えます
  （その時はもう一度JSONを読み込めばOK）
