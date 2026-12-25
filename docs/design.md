# 設計書(2026-12-15 承認済み)

## 1. 全体の構成

ブラウザ(HTML / CSS / JavaScript) ⇔ REST API(JSON) ⇔ サーバー ⇔ データベース

ブラウザはデータベースへ直接接続しません。権限の確認と金額の計算は、すべてサーバーで行います。

ダッシュボードの天気だけは、サーバーが外部サービス「天気予報 API(livedoor 天気互換)」(https://weather.tsukumijima.net/)から取得します(2026-12-24 追加)。ブラウザは外部へ接続しません。

## 2. 画面一覧

| 画面 | 利用者 | 主な内容 |
|---|---|---|
| ログイン | 全員 | メールアドレス、パスワード |
| アカウント登録 | 全員 | 氏名、メールアドレス、パスワード。登録後は「承認待ち」と表示 |
| ダッシュボード | admin / worker | ステータスごとの件数、進捗率、出荷日ごとの一覧、製品ごとの数量と在庫、期限切れの警告。初期表示は今日以降でデータのある3日分。各拠点(北海道・東京・大阪・福岡)の今日・明日・明後日の天気 |
| 出荷データ一覧 | admin | 検索、個別の登録・修正・削除、一括修正、一括削除 |
| CSV取込 | admin | ファイル選択 → プレビューとエラー表示 → 確定 |
| 変更履歴 | admin | 出荷データとアカウントの変更を新しい順に表示 |
| 作業リスト一覧 | admin / worker | 出荷日ごとのリスト。作成できるのはadminのみ |
| 作業リスト詳細 | admin / worker | 棚番号順の明細、製品番号と数量の確認、完了操作 |
| アカウント管理 | admin | 承認、停止、権限の変更 |

## 3. データベース設計

### ER図

```mermaid
erDiagram
  products ||--o{ orders : "製品番号"
  orders ||--o| work_list_items : "作業リストに入る"
  work_lists ||--|{ work_list_items : "明細"
  users ||--o{ work_lists : "作成"
  users ||--o{ work_list_items : "完了"
  users ||--o{ history : "操作"
```

session と login_attempts は、他の表と紐付かないため省略しています。

### users(アカウント)
| 項目 | 内容 |
|---|---|
| id | 主キー |
| name | 氏名 |
| email | メールアドレス(重複不可) |
| password_hash | ハッシュ化したパスワード |
| role | admin(管理者) / worker(作業者)。初期値 worker |
| status | pending(承認待ち) / active(利用中) / suspended(停止中) |
| created_at | 登録日時 |

### products(製品マスタと在庫マスタ)
| 項目 | 内容 |
|---|---|
| product_code | 製品番号(主キー) |
| name | 製品名 |
| unit_price | 販売単価 |
| stock_quantity | 在庫数 |
| shelf_code | 倉庫棚番号 |

2つのマスタは製品番号が1対1で対応するため、1つの表にまとめます。

### orders(出荷データ)
| 項目 | 内容 |
|---|---|
| id | 主キー |
| order_number | 注文番号(重複不可、変更不可) |
| ship_date | 出荷日 |
| customer_name | 顧客名 |
| product_code | 製品番号(productsを参照) |
| product_name | 登録時の製品名 |
| quantity | 注文数(1以上の整数) |
| prefecture | 納品先の都道府県 |
| status | ordered(受注済) / picking(出荷作業中) / in_transit(配送中) / delivered(配送済)。CSVでは日本語の表示名で読み書きする |
| unit_price | 登録時の販売単価 |
| amount | 販売金額(注文数 × 販売単価) |
| version | 同時更新を検出するための番号 |
| created_at / updated_at | 登録日時、更新日時 |
| deleted_at | 削除日時。空でなければ一覧から隠す |

### work_lists(作業リスト)
| 項目 | 内容 |
|---|---|
| id | 主キー |
| ship_date | 対象の出荷日 |
| status | not_started(未着手) / in_progress(作業中) / completed(完了) |
| created_by | 作成したadmin(初期取込で作ったリストは空) |
| created_at | 作成日時 |

### work_list_items(作業リストの明細)
| 項目 | 内容 |
|---|---|
| id | 主キー |
| work_list_id | 作業リスト |
| order_id | オーダー(重複不可。同じオーダーが複数のリストに入るのを防ぐ) |
| completed_by / completed_at | 完了した人、日時 |

### session(ログイン状態)
connect-pg-simple が使う表です。セッションID、ログイン情報、有効期限を保存します。

### history(変更履歴)
| 項目 | 内容 |
|---|---|
| id | 主キー |
| created_at | 操作日時 |
| user_id / user_name | 操作した人 |
| action | 操作の種類(登録、修正、削除、復元、CSV取込、アカウント変更) |
| target | 注文番号、またはアカウントの氏名 |
| changes | 項目ごとの変更前と変更後 |

### login_attempts(ログイン試行の回数)
メールアドレスを変換した値、回数、開始日時を保存します。

## 4. REST API一覧

| メソッド | URL | 内容 | 権限 |
|---|---|---|---|
| POST | /api/auth/register | アカウント登録 | 全員 |
| POST | /api/auth/login | ログイン | 全員 |
| POST | /api/auth/logout | ログアウト | ログイン中 |
| GET | /api/auth/me | 自分の情報 | ログイン中 |
| GET | /api/users | アカウント一覧 | admin |
| PATCH | /api/users/:id | 承認、停止、権限変更 | admin |
| GET | /api/products | 製品と在庫の一覧 | admin |
| GET | /api/orders | 出荷データの検索 | admin |
| POST | /api/orders | 個別登録 | admin |
| PATCH | /api/orders/:id | 個別修正 | admin |
| DELETE | /api/orders/:id | 個別削除 | admin |
| POST | /api/orders/import/preview | CSVの検査(保存しない) | admin |
| POST | /api/orders/import | CSVの取込 | admin |
| POST | /api/orders/bulk-update | 一括修正(出荷日) | admin |
| POST | /api/orders/bulk-delete | 一括削除 | admin |
| POST | /api/orders/bulk-restore | 削除データの復元 | admin |
| GET | /api/history | 変更履歴 | admin |
| POST | /api/orders/:id/status | 配送済への変更、1段階戻す | admin |
| GET | /api/work-lists/candidates | 作業リストを作れる出荷日と件数 | admin |
| DELETE | /api/work-lists/:id | 作業開始前の作業リストの削除 | admin |
| POST | /api/work-lists/:id/items/:itemId/undo | 明細の完了の取消 | admin / worker |
| GET | /api/work-lists | 作業リスト一覧 | admin / worker |
| POST | /api/work-lists | 出荷日を指定して作成 | admin |
| GET | /api/work-lists/:id | 作業リスト詳細 | admin / worker |
| POST | /api/work-lists/:id/start | 作業開始(出荷作業中へ) | admin / worker |
| POST | /api/work-lists/:id/items/:itemId/complete | 明細の照合と完了 | admin / worker |
| POST | /api/work-lists/:id/ship | 全明細の完了後、配送中へ | admin / worker |
| GET | /api/dashboard | 件数、進捗率、出荷日ごとの一覧、製品ごとの数量と在庫、期限切れ | admin / worker |
| GET | /api/weather | 各拠点の今日・明日・明後日の天気(外部サービスから取得) | admin / worker |

## 5. 権限表

| 操作 | admin | worker |
|---|---|---|
| ダッシュボードの閲覧 | ○ | ○ |
| 作業リストの閲覧、作業開始、明細の照合と完了、完了の取消、配送中への変更 | ○ | ○ |
| 作業リストの作成、作業開始前の削除 | ○ | × |
| 出荷データの登録、修正、削除、CSV取込 | ○ | × |
| 配送済への変更 | ○ | × |
| ステータスを1段階戻す | ○ | × |
| アカウントの承認、停止、権限変更 | ○ | × |

## 6. 仕様の補足(この設計で決めた案)

1. **最初のadmin:** サーバー側の専用コマンドで作ります。登録画面からadminになる方法は設けません。
2. **変更できるオーダー:** 修正と削除ができるのは、作業リストに入っていない「受注済」だけです。「配送中」「配送済」は変更できません(2026-12-23 決定)。
3. **配送済への変更:** 倉庫を出た後の操作なので、adminのみとします。
4. **ステータスを戻す操作:** 「出荷作業中」から「受注済」へ戻すと、作業リストから外れます。「配送中」から「出荷作業中」へ戻すと、明細は未完了に戻ります。
5. **CSV取込の注文番号:** 空欄なら自動で付けます。登録済みの番号やファイル内での重複はエラーにします。
6. **サンプルデータの「出荷作業中」5件:** 対応する作業リストがないため、初期取込時に出荷日ごとのリスト(3件)を自動で作ります。
7. **在庫不足の判定:** 同じリスト内の製品ごとの合計数量と、在庫数を比べます。
8. **天気の表示(2026-12-24 追加):**
   - 拠点と地域IDは固定です(北海道=札幌 016010、東京 130010、大阪 270000、福岡 400010)。利用者の入力を接続先に使いません。
   - 表示するのは天気の文章だけです(気温と降水確率は表示しません)。
   - サーバーが4拠点を0.6秒ずつあけて順番に取得し、30分使い回します。一部の拠点が取れなかったときは5分後に取り直し、それまでは前回のデータを表示します。
   - 1回の取得は5秒で打ち切ります。別の場所への転送には付いていかず、100KBを超える応答や想定外の形のデータは使いません。
   - ダッシュボードの他の部分とは別に読み込みます。取得できないときは天気の欄だけに「天気を取得できませんでした」と表示します。
   - 日付が変わった後は、過ぎた日の予報を表示しません。
   - 画面に出典と発表時刻を表示します。参考情報として扱い、業務の判断の根拠にはしません。

## 7. 実装計画

| 段階 | 内容 | 確認方法 |
|---|---|---|
| 2 | 環境構築、DB作成、サンプルデータの取込 | 44件、10製品、ステータス別件数がCSVと一致 |
| 3 | ログイン、アカウント管理 | 未承認、停止中、権限外の操作が拒否される |
| 4 | 出荷データ管理、CSV取込 | エラーが1件でもあれば全件が取り込まれない |
| 5 | 作業リスト、ステータス更新 | 二重登録、照合ミス、段階の飛び越しが拒否される |
| 6 | ダッシュボード | サンプルデータで進捗率が約45%(20 ÷ 44) |
| 7 | 全体テスト、README | 完了条件をすべて確認 |
| 8 | GitHubへのプッシュ | 秘密情報が含まれていないことを確認 |
| 9 | Herokuでの公開 | 公開先で主要な操作を確認 |
