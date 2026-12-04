# ことばカード

iPhoneのホーム画面に追加して使える、Anki風の暗記カードアプリです。
外部ライブラリを使わず、HTML・CSS・JavaScriptだけで動作します。

iPhone 15の縦画面（393×852px）を基準に、Dynamic Island周辺とホームインジケータの安全領域へ対応しています。

現在の学習データはブラウザの`localStorage`に保存します。Supabaseにはまだ接続していません。

## 主な機能

- CSVから未登録カードだけを追加
- アプリ内でカードを1枚ずつ登録・編集・削除
- 登録フォームを必要なときだけ開くコンパクト表示
- カード一覧を1ページ10枚で表示
- カードを編集しても学習状況と復習履歴を保持
- 削除したCSVカードの自動復活を防止
- 新規カードは1セット最大3枚
- 1セットは最大10枚
- 「もう一度」→期限切れ復習→新規カードの順で出題
- SM-2による復習間隔の計算
- 4段階の評価結果をセット終了時に表示
- PWAとしてホーム画面から起動
- 一度読み込んだ後のオフライン利用

## ファイル構成

| ファイル | 役割 |
|---|---|
| `index.html` | 学習画面と結果画面 |
| `style.css` | スマホ向けの見た目 |
| `app.js` | CSV読み込み、SM-2、出題選択、学習・管理画面の操作 |
| `store.js` | カード、復習履歴、削除済みIDの保存処理 |
| `cards.csv` | 最初に読み込むカードデータ |
| `manifest.json` | PWAの名前、色、アイコン設定 |
| `service-worker.js` | オフライン用キャッシュ |
| `icon-180.png` | iPhoneホーム画面用の仮アイコン |
| `icon-192.png` | PWA用の仮アイコン |
| `icon-512.png` | PWA用の仮アイコン |
| `README.md` | この説明書 |

## カードを追加する方法

### アプリ内で1枚ずつ登録する

画面上部の「カード管理」を開き、外国語と日本語訳を入力して「カードを登録」を押します。読み方と文法メモは空欄でも登録できます。

登録済みカードの「編集」では教材内容だけを変更し、学習状況と復習履歴は保持します。「削除」では確認画面を表示し、削除を確定すると対応する復習履歴も削除します。

アプリ内で登録した内容はブラウザ内だけに保存され、`cards.csv`は変更されません。

### cards.csvから追加する

`cards.csv`へ次の列を持つ行を追加します。

```csv
id,foreign,japanese,romanization,grammar
ko-0009,새 문장,新しい文,sae munjang,文法メモ
```

`id`はほかのカードと重複しない値にします。アプリを次に起動すると、新しい`id`のカードだけが追加されます。すでに保存されているカードの学習状況は上書きされません。アプリ内で削除済みのIDは再追加されません。

## 動作確認時の注意

CSVとService Workerを読み込むため、`index.html`の直接ダブルクリックではなく、HTTPサーバー経由で開きます。PWA機能は`HTTPS`または`localhost`で動作します。

Service Workerが使用するファイルを変更したときは、`service-worker.js`の`CACHE_NAME`も新しい名前へ変更すると、古いキャッシュが確実に入れ替わります。

## 将来のSupabase対応方針

現在はSupabaseに接続せず、`localStorageStore`だけを使用します。個人のSupabase Project URLやAPIキーは、このリポジトリに含めません。

Supabaseへの登録後、`localStorageStore`と同じ5つの非同期関数を持つ`supabaseStore`を作ります。

- `getDueCards(limit)`
- `getNewCards(limit)`
- `saveCard(card)`
- `addReview(log)`
- `importCards(cards)`

将来の設定画面では、利用者が次を入力・変更・削除できるようにします。

- 保存先（localStorageまたはSupabase）
- Supabase Project URL
- Supabase Publishable Key

設定の読み書きと、選択された保存先の決定は`store.js`内にまとめます。画面側の`app.js`は、引き続き共通の`store`だけを使用します。そのため、画面処理とSM-2計算を保存先に合わせて変更する必要はありません。

### localStorageのキー

| キー | 保存内容 | 現在の使用状況 |
|---|---|---|
| `app:cards` | カードの学習状況 | 使用中 |
| `app:reviews` | 復習履歴 | 使用中 |
| `app:deleted_card_ids` | 削除済みカードのID | 使用中 |
| `app:storage_mode` | 保存先の選択 | 将来追加 |
| `app:supabase_url` | Supabase Project URL | 将来追加 |
| `app:supabase_key` | Supabase Publishable Key | 将来追加 |

将来追加する3つの設定値も、画面から`localStorage`を直接操作せず、`store.js`内の関数を通して読み書きします。一度入力した設定はブラウザ内へ保存し、次回起動時に読み込みます。

### 保存先の切り替えとデータ移行

保存先を選ぶ処理と、既存データを別の保存先へコピーする処理は別機能にします。

- 保存先を変更しただけでは、既存データを削除しない
- 保存先を変更しただけでは、別の保存先へ自動コピーしない
- 同じIDのデータを確認なしに上書きしない
- データ移行は、将来専用の操作として明示的に実行する

### 接続情報のセキュリティ

- 使用するのはSupabase Publishable Keyだけとする
- Secret Keyと`service_role` keyは使用・保存しない
- Project URLとPublishable KeyをGitHub上のコードへ直接記載しない
- 接続情報をコンソールやエラーメッセージへ出力しない
- Supabaseへの通信にはHTTPSだけを使用する
- localStorageは暗号化された保存領域ではないことを前提とする
- APIキーをSHA-256などでハッシュ化しない（通信には元のキーが必要なため）
- 利用者のパスワードを独自にlocalStorageへ保存しない
- 将来はSupabase Authenticationで本人認証を行う
- RLSを有効にし、認証済み利用者が自分のデータだけを閲覧・変更できるようにする

### 現在は実装しない機能

- Supabaseへの実際の接続
- APIキーの入力画面
- 保存先の選択画面
- ユーザー認証
- クラウドへのデータ移行
- PCとスマートフォン間の同期

これらの機能を想定した余分な分岐や仮の接続コードは、現在のアプリには追加していません。
