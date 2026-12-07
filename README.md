# Event Scheduler

カンファレンスのセッション管理・スタッフ配置を行うWebアプリケーション。

## 利用方法

### スタッフ登録とログイン

管理者が `/admin/accounts` にメールアドレスを登録したら、スタッフ本人が `/login` から登録アドレス宛てにログインメールを送ります。ホーム画面に追加したアプリを使う場合は、アプリに戻ってメールの8桁のコードを入力してください。ブラウザーではメールのリンクを開いてもログインできます。コードとリンクは発行から20分以内に、どちらか一方を1回だけ使えます。

同じ人に別のメールアドレスがある場合は、アカウント一覧でその人の「メールを管理」から追加します。どの登録アドレスでも同じプロフィールとセッション希望を開けます。「お知らせ」から送ったメールはその人の全登録アドレスに届きます。

プロフィール設定で LINE・Google・GitHub を連携すると、次回から「連携したアカウントでログイン」でそのサービスを選んでログインできます。複数のサービスを連携でき、メールでのログインも引き続き使えます。GitHubを連携すると、メンバープロフィールのGitHub欄が空の場合はユーザー名からURLが自動入力されます。GitHub・LinkedInのリンクは保存するとメンバーに表示され、空欄にして保存すると削除できます。

メニューの「TODO」には、未登録で今回答できる項目の件数が表示されます。「TODO」を開き、「希望時間帯」で、参加できる日の時間帯を入力します。「適用」を押すとその日だけが保存されるので、途中で画面を閉じても続きから入力できます。セッション希望の登録へ進むと、未入力の日はまとめて不参加になります。参加日のセッション希望を提出すると完了です。受付中は後から希望時間帯を変更して参加日を追加できます。

### 管理者の基本的な流れ

1. **部屋を登録** — 会場の部屋名・収容人数を設定
2. **セッションを登録** — セッショングループ（日程）ごとに、タイトル・時間・部屋を設定。LT・パネルディスカッションは複数登壇者に対応
3. **スタッフを登録** — 名前・スキル・対応可能時間帯・セッション希望を設定
4. **スタッフを配置** — 手動配置、または自動配置アルゴリズムで一括割り当て
5. **確認・エクスポート** — 全体スケジュール・各メンバーのプロフィールで担当を確認し、Excel出力

### OSS Japan 2026 の企画を取り込む

公式の合同プログラムから、日時（日本時間）・部屋・トラック・登壇者・各企画のリンクを収めた復元用 ZIP を生成できます。前日の受付、Automotive Linux Summit、Embedded Linux Conference Asia の企画も含みます。[Linux Foundation の公式日程](https://events.linuxfoundation.org/open-source-summit-japan/program/schedule/)・[合同プログラム](https://ossjapan2026.sched.com/)

```sh
uv run python scripts/ossj_2026_program.py backups/ossj-2026-program.zip
```

生成する ZIP は画像付きのバックアップ形式（バージョン6）です。管理者で「入出力」→「バックアップから復元」を開き、生成した ZIP を選択します。復元すると現在の企画・スタッフ・配置・イベント設定を置き換えるため、空のイベントへの初回投入に使用してください。公式日程に記載のない部屋の定員と必要スタッフ数は 0 で取り込みます。配置を始める前に必要人数を設定してください。日程を再取得する際は新しい出力ファイル名を指定します。

ZIP には公式の登壇者プロフィールへのリンクと掲載写真が含まれます。すでに企画を登録したローカル環境へ写真を追加する場合は、新しく生成した ZIP を指定して次のコマンドを実行します。公式の企画リンクと登壇者表記が一致した予定だけを更新し、同じ写真は一度だけ保存します。

```sh
cd web
node --import tsx scripts/import-ossj-speakers.ts ../backups/ossj-2026-program.zip
```

### 既存の担当表に公式の講演時刻を反映する

管理画面からイベントのバックアップ ZIP（バージョン6または7）を取得し、`local-data/` に置きます。公式時刻はシフトの勤務時刻とは別の項目に保存します。更新した時刻と、確認済みの講演の組み合わせは次回のバックアップ・復元にも引き継がれます。

公式カレンダーを `local-data/calendars/<公式ホスト名>/all.ics` に用意し、次のコマンドで更新予定件数と要確認のセッションIDを確認します。OSS Japan と ONE Summit Japan の両方のファイルを使います。公式サイトから直接取得する場合は `--source-dir local-data/calendars` を `--fetch` に置き換えてください。

```sh
uv run python -m scripts.refresh_official_session_times local-data/backup.zip --source-dir local-data/calendars
```

通常は開催元と公式UID、講演名が一致する枠を更新します。複数講演をまとめた担当や名称を変更した枠は公式日程を確認し、手元の JSON ファイルで対象を指定します。以下の値は形式を示す架空の例です。`anchor_uid` は担当枠に登録済みの正規UID、`title` は現在の担当名、`member_uids` は同じ開催元の公式カレンダーから確認したUIDです。登録した複数講演の最初の開始と最後の終了が公式時間になります。公式日程から消えた講演や中止の講演は要確認として扱い、保存済みの値を維持します。

```json
[{"provider":"ossjapan2026.sched.com","anchor_uid":"example-anchor","title":"サンプル担当","member_uids":["example-anchor","example-next"]}]
```

次の例では、元の ZIP を残したまま、写真などを引き継ぐ新しい ZIP と、運用中の D1 に適用できる差分 SQL を出力します。確認済みの対応表がなければ `--bundles` を省略できます。片方の出力だけが必要な場合は `--output` または `--sql` のいずれかを指定します。

```sh
uv run python -m scripts.refresh_official_session_times local-data/backup.zip \
  --source-dir local-data/calendars --bundles local-data/bundles.json \
  --output local-data/updated.zip --sql local-data/official-hours.d1.sql
```

#### staging での予行と本番反映

1. `main` の変更は staging に、公開した Release は production にデプロイされます。対象環境の「Deploy to Cloudflare」が成功すると、公式時刻の保存に必要な `0012_official_session_hours.sql` が適用済みです。公式カレンダーの同期は別途実行します。
2. 一度取得した両方の `all.ics` と確認済みの対応表を、予行から本番の検証まで同じものに固定します。まず staging の管理画面でバックアップを取得し、環境ごとの新しい作業ディレクトリに `before.zip` として保存します。カレンダー、対応表、ZIP、SQL は Git 管理外の `local-data/` で扱います。
3. リポジトリのルートで次を実行し、予定件数と要確認のセッションを確認します。以下の例では、確認済みの対応表を `local-data/bundles.json` に置きます。個別に指定する講演がなければ `--bundles` を省略できます。

   ```sh
   target=staging
   sync_dir="$(pwd)/local-data/official-hours/$target"
   uv run python -m scripts.refresh_official_session_times "$sync_dir/before.zip" \
     --source-dir local-data/calendars --bundles local-data/bundles.json \
     --sql "$sync_dir/apply.sql" --rollback-sql "$sync_dir/rollback.sql"
   ```

4. 対象環境の `CLOUDFLARE_ACCOUNT_ID` と `CLOUDFLARE_API_TOKEN` を使い、その環境の D1 を解決します。アカウントと DB 名（`event-scheduler-staging-v2` または `event-scheduler-production-v2`）を確認してから差分 SQL を適用します。更新は講演の正規 ID、担当名、シフト時刻、更新前の公式情報が一致した行に限られます。

   ```sh
   (cd web && node scripts/prepare-cloudflare.mjs "$target" --storage-only)
   (cd web && npx --no-install wrangler d1 execute "event-scheduler-${target}-v2" \
     --config wrangler.deploy.json --remote --file "$sync_dir/apply.sql")
   ```

5. 対象環境から新しく取得した `after.zip` で、同じカレンダーと対応表を使ってもう一度 dry-run します。更新予定が0件であること、要確認の一覧が想定どおりであること、代表の担当カードに両方の時間帯が表示されることを確認します。更新予定が残る場合は、新しいバックアップで変更された担当を確認し、残りの差分を作り直します。

   ```sh
   uv run python -m scripts.refresh_official_session_times "$sync_dir/after.zip" \
     --source-dir local-data/calendars --bundles local-data/bundles.json
   ```

6. staging で確認後、対象の Release を本番へデプロイし、`target=production` として本番の最新バックアップから手順2以降を繰り返します。`before.zip` と、その環境で生成した `rollback.sql` は対で保管します。切り戻す場合は手順4の適用ファイルを `rollback.sql` に変更します。適用後に担当や公式情報が編集された行はスキップされるため、その行は最新のバックアップで確認します。

   適用用・切り戻し用 SQL の先頭には共通の実行 ID（`Rollout`）があります。切り戻し後、次のクエリにその ID を指定してください。0件なら対象行はすべて復元済みです。残った行は編集内容を確認してから個別に判断します。

   ```sql
   SELECT session_id FROM official_hours_rollout_receipts
   WHERE rollout = '<実行 ID>';
   ```

### 主な機能

メニューの「メンバー稼働状況」から、ログインしたメンバー全員が日別の参加予定、在席時間、担当シフトと空き時間を確認できます。

| タブ | 内容 |
|------|------|
| 全体スケジュール | 全セッション・配置表の表示 |
| メンバー一覧 | 名前からプロフィールを開き、直近の担当予定やすべての担当を確認 |
| 会場 | 会場地図の表示 |
| 全体スケジュール管理 | セッションの追加・編集・削除 |
| スタッフ管理 | スタッフの登録、希望・可用時間の編集、メンバープロフィールの表示 |
| 部屋管理 | 部屋の追加・編集・削除 |
| 会場地図 | フロアマップ画像のアップロード |
| 配置アルゴリズム | スキル・希望・バランスを考慮した自動配置 |
| エクスポート | Excel出力、バックアップZIPの保存・復元 |
| 公開API | スケジュールJSONの外部配信、Webhook・GitHub Actions連携 |
| バックアップ | 自動バックアップ（間隔/毎日）、手動バックアップ、リストア、履歴管理 |
| 設定 | アプリタイトル、カテゴリ管理、セッショングループ管理、データ初期化 |

### セッション形式

デフォルトで以下の形式が用意されています。設定画面から追加・編集・削除が可能です。

- **通常セッション** — 1人の登壇者による発表
- **LT（ライトニングトーク）** — 複数登壇者を登録可能
- **パネルディスカッション** — 複数登壇者を登録可能

### 公開API

イベント公式サイト等の外部サイトからスケジュールデータをJSON形式で取得できるAPIを提供します。各セッションの `source_url` に公式プログラムへのリンクが入り、登録されていない場合は空文字になります。

- **スナップショット方式** — 「パブリッシュ」で確定したデータのみ公開。編集中のデータは外部に漏れません
- **APIキー認証** — クエリパラメータまたはヘッダーで認証
- **Webhook** — パブリッシュ時に任意のURLへPOST通知
- **GitHub Actions連携** — パブリッシュ時にworkflow_dispatchを自動実行し、GitHub Pages等のキャッシュを更新
- **パブリッシュ履歴** — 過去のスナップショットに切り替え可能

### 自動配置アルゴリズム

スタッフの希望・スキル・対応可能時間・負荷バランスをスコアリングして最適な配置を算出します。配置後に手動で調整も可能です。

**自動配置は日程ごとに実行します。** グループやカテゴリの画面から実行しても、選んだ日の全カテゴリが対象です。一部の枠だけを配置するには「セッションを選んで配置」で対象を指定します。

配置を一括解除するときは、確認画面で対象と件数を確認してください。グループ・カテゴリではその範囲の全日程、全体活動では選んだ日の全体活動が対象です。

- 活動可能時間・時間重複・移動時間・最大稼働時間（`max_hours`）といったハード制約と、負荷の平準化は **1日単位** で適用します
- 日をまたいだ担当の偏りは、ハード制約ではなくスコアのソフトな減点として考慮します
- 他の日の配置は書き換えません。3日開催なら3回実行してください

### オフライン利用

ログイン後にオンラインで画面を開くと、端末に担当表と画像を保存します。全体スケジュール、メンバー一覧と各メンバーの担当予定、場所ごとの担当表はオフラインでも参照できます。編集と保存には接続が必要です。共有端末では利用後にログアウトしてください。

### シフト開始前の通知

Web Push を設定した環境では、ログイン後にマイページの「自分の担当」から端末ごとに通知を有効にできます。「受け取らない」を選ぶとその端末では案内が閉じます。あとから「プロフィール設定」の「シフト開始前の通知」で受け取りを開始・停止できます。iPhone・iPad（iOS / iPadOS 16.4以降）では、ホーム画面に追加したアプリを開いて許可してください。通知をタップすると該当の担当が開きます。サーバーは5分ごとに開始まで10分以内の担当を確認します。9:00開始のシフトは8:50、9:03開始なら8:55の回が配信の目安です。通信や端末の設定により到着が遅れる場合があります。

## 開発環境

Next.js のページと Route Handlers を OpenNext で Cloudflare Workers に配置します。部屋・セッション・スタッフ・配置・設定は D1、写真・会場地図・バックアップ・公開スナップショットは非公開の R2 バケットに保存します。Worker の Cron Trigger がバックアップ設定を5分ごとに確認します。

ローカル開発には Node.js 24 と pnpm 12 を使います。データは Wrangler のローカル D1 と R2 に保存されます。

```sh
cd web
pnpm install --frozen-lockfile
cp -n .dev.vars.example .dev.vars
# 初回は .dev.vars の INITIAL_ADMIN_EMAIL に自分のメールアドレスを設定
pnpm dev
```

`pnpm dev` はローカル D1 に未適用のマイグレーションを適用し、初期登録を済ませてから開発サーバーを起動します。ログイン名簿が空のときだけ、`INITIAL_ADMIN_EMAIL` のアドレスを管理者として登録します。シェルの環境変数でも指定できます。次回からは `pnpm dev` だけで起動できます。リポジトリのルートでは `make dev` で同じ処理を実行できます。

**ローカルのメンバー名簿**は、Git 管理外の `local-data/members.csv` に UTF-8 で置きます。先頭行は `name,email,additional_emails,slack_user_id` です。1人を1行とし、`email` に主アドレス、`additional_emails` に確認済みの別アドレスをセミコロン区切りで記入します。別アドレスと Slack ユーザー ID は空欄でも登録できます。Slack ワークスペース ID を使う場合は `local-data/slack-team-id.txt` に1行で記入します。

`make init-local` と `make dev` は管理者の初期登録後にこの名簿を取り込みます。件数だけを確認するには `cd web && node --import tsx scripts/import-local-members.ts --dry-run`、反映するには `--apply` を使います。メールアドレスか Slack ID から本人を照合し、氏名だけが一致する行、管理者、無効アカウントはスキップします。再実行時は不足分だけを追加します。Slack ユーザー ID とワークスペース ID が揃うと、ログイン中のメンバーのプロフィール画面に DM リンクが表示されます。

ブラウザで `http://localhost:3000/login` を開き、登録アドレスでログインメールを要求してください。ローカルの HTTP 環境では、開発サーバーのターミナルに `Local sign-in code:` と `Local sign-in link:` が表示されます。ログイン画面にコードを入力するか、URL を開いてログインします。

`APP_ORIGIN` にはブラウザで実際に開く URL を設定します。Firebase をローカルで試す場合は `localhost` を承認済みドメインに加えてください。[メール・外部ログインの設定](.github/workflows/README.md#スタッフ個別ログインの準備)

管理画面は `/admin/` 配下にあります。従来の管理URLも使えます。たとえば `/accounts?add=admin` は、同じフォームを開く `/admin/accounts?add=admin` に転送されます。開発環境とステージングでは、管理者が「セッション希望をプレビュー」から受付中のTODO一覧を開き、希望時間帯と日程ごとのセッション希望の登録を試せます。試した内容はそのログインセッションだけに保存され、管理メニューを開くか「プレビューを終了して管理画面に戻る」を押すと破棄されます。本番ではプレビューを無効にしています。

開発中に実際の受付状態でスタッフ画面を確認するには、`web/.dev.vars` に `DEVELOPMENT_ROLE_SWITCH=1` を設定して開発サーバーを再起動します。管理者としてログインすると、管理者表示とスタッフ表示を切り替えられます。スタッフ表示では、ログイン中のアカウントに紐付いた担当表が表示され、API にもスタッフ権限が適用されます。staging ではこの切り替えが有効です。

| コマンド | 用途 |
|---|---|
| `make test` | TypeScript、スケジューラ、D1・R2 のテスト |
| `make preview` | 本番形式のバンドルをビルドし、ローカル Worker で確認 |
| `make sync-staging` | 本番のイベントと名簿で staging を更新し、メールアドレスをマスク |
| `make deploy ENV=staging` | GitHub Actions から staging をデプロイ |

### 本番データで staging を更新する

`make sync-staging` は、本番の管理者用エクスポートから日程、講演、会場、画像、スタッフ、希望、配置、提出状況とログイン名簿を取り込みます。staging のイベントとアカウントは全件置き換わり、実行者を含む全員が再ログインします。

1. 同期機能を含むバージョンを staging にデプロイし、ローカルで `make install` を実行します。
2. リポジトリ直下に `.env.staging-sync` を作成し、`chmod 600 .env.staging-sync` を実行します。各環境の管理者としてログイン済みのブラウザから、開発者ツールの Cookie 一覧にある `es_session` の**値だけ**をそれぞれ設定します。`STAGING_MAILBOX` は staging の `staging_mailbox` に設定されている、プラス記号を含まない転送先です。このファイルは Git の管理対象外です。

   ```dotenv
   PROD_SESSION=<本番の管理者セッション>
   STAGING_SESSION=<stagingの管理者セッション>
   STAGING_MAILBOX=<stagingで設定済みの転送先>
   ```

3. リポジトリ直下で `make sync-staging` を実行します。成功すると件数と、次回ログインに使える管理者アドレスが表示されます。staging に再ログインしたら、次の実行前に `STAGING_SESSION` を更新します。

たとえば転送先が `tester@example.test` の場合、本番アカウント42の主アドレスは `tester+test-42@example.test`、追加アドレスは `tester+test-42-1@example.test` になります。実アドレスはローカルで変換し、イベントの連絡先や説明文に含まれるメールアドレスも置換します。氏名、電話番号、画像の内容はそのまま取り込みます。再ログインにはマスク済みアドレス宛てのメールを使います。

本番への通信は `https://lfstaff.shion.dev` の名簿とバックアップへの GET に限定されます。書き込み先は `https://stg.lfstaff.shion.dev` に固定され、staging 専用のメール制限と転送先を照合します。同期中に本番名簿や staging のイベントが変わった場合は、再実行してください。本番のログインセッション、外部ログイン連携、メールの配信履歴は取り込みません。

### 本番のイベントをローカルで試す

リポジトリ直下で `mkdir -p -m 700 local-data` を実行し、個人情報を含むファイルの保存先を用意します。このディレクトリは Git 管理外です。

1. 本番に管理者でログインし、「入出力」の「バックアップ ZIP」を `local-data/backup.zip` として保存します。日程・スタッフ・希望・配置・画像が入っています。
2. 続けて同じブラウザで本番の `/api/accounts` を開き、JSON を `local-data/accounts.json` として保存します。権限・登録アドレス・スタッフとの対応が入っています。

```sh
cd web
pnpm run import:snapshot ../local-data/backup.zip ../local-data/accounts.json ../local-data/event-copy
pnpm run dev:snapshot ../local-data/event-copy
```

取り込みが完了すると、部屋・セッション・スタッフ・配置・アカウント・メールアドレスの件数が表示されます。専用のローカル D1・R2 を使うため、通常の `pnpm dev` と並行して起動できます。

1. `http://127.0.0.1:3100/login` を開き、名簿にある有効なアドレスでログインリンクを要求します。
2. サーバーを起動したターミナルの `Local sign-in link:` に続く URL を開きます。ログインリンクの配信先はこのコンソールだけです。
3. 管理者なら全体の配置、スタッフなら自分の担当表と希望登録を確認します。写真や会場地図もローカルの R2 から読み込みます。

`Ctrl+C` で停止し、次回は同じディレクトリを指定して `dev:snapshot` で再開します。本番の最新状態を取り直すときは ZIP と名簿を再度保存し、取り込み先に新しいディレクトリを指定してください。本番のログインセッション、外部ログインの連携情報、通知の配信履歴と受信設定はコピーの対象外です。

### ブラウザテストと画面比較

PR の「Workers checks」は、仮の名簿と空の D1・R2 でスタッフと管理者の操作を確認します。スマホ幅では Chromium と iPhone 設定の WebKit を使います。画面比較は Linux、ブラウザ、日本語フォントを固定して実行します。`qa/volunteer-verified` ブランチに push したときも同じテストが実行されます。

意図したデザイン変更で比較に失敗したら、実行結果の `synthetic-screen-differences` から実画像と差分を確認します。承認する実画像だけを `web/e2e/__screenshots__/<project>/` の同名の基準画像と置き換え、PR に追加して再実行してください。名簿やブラウザのログイン状態は Git 管理外です。

### バックアップの画像

自動バックアップはイベントデータと画像の参照先を保存します（バージョン7）。日程、スタッフ、希望、提出状況、配置は画像付き ZIP と同じ内容です。復元先の R2 に残っている画像はそのまま表示されます。該当ファイルがない場合は写真や地図の画像欄が空になります。

手動では「入出力」または「自動バックアップ」画面で「画像なし」「画像付き」を選べます。別環境に写真・会場地図も復元する場合や、R2 の画像自体を保管する場合は「画像付き」を選んでください。既存の画像付き ZIP（バージョン6）も復元できます。

## デプロイとデータ復元

`main` の Worker・ワークフロー変更は staging に、GitHub Release の公開時は production にデプロイされます。各環境は専用の Worker・D1・R2 を使用します。イベントのバックアップには開催日程、シフト、希望順位、日別の活動可能時間、提出状況と配置が含まれます。ログインアカウント、追加のメールアドレス、外部連携の認証情報は各環境で管理します。Cloudflare と GitHub の設定、現行スキーマの SQLite と画像の取り込み、Worker の切り戻し手順は[デプロイガイド](.github/workflows/README.md)を参照してください。

## ライセンス

MIT

### ChatGPT Web から変更案を作成する

管理者は ChatGPT で開催日・部屋・セッション・運営シフト枠・担当配置の変更を提案できます。保存すると ChatGPT がその版のレビューリンクを返します。管理画面の「変更案」で変更前後と配置への影響を確認し、「第○版を適用」を押すと全件をまとめて反映します。1案に最大80操作を保存できます。「棄却」はスケジュールを更新せずにその案を終了し、一覧から確認待ち・適用済み・棄却済みの各状態を確認できます。対象データの競合や新しい版がある場合は差分の再確認が必要です。外部向けスケジュールは従来どおり別途パブリッシュします。

1. 接続先の GitHub Environment にランダムな OAuth クライアントシークレットを `MCP_CLIENT_SECRET` として設定し、通常のワークフローで D1 マイグレーションと Worker をデプロイします。ローカルでは同名の変数を `web/.dev.vars` に設定できます。
2. ChatGPT Web のカスタム MCP 接続設定に `https://<APP_ORIGIN のホスト>/mcp` を登録します。認証に OAuth を選択し、クライアント ID に `event-scheduler-chatgpt`、シークレットに同じ値を指定します。各環境の URL とシークレットを組にします。
3. 管理者としてログインし「接続を許可する」を選択します。接続は認可コードと PKCE を使用します。コールバックは `https://chatgpt.com/connector_platform_oauth_redirect` です。
4. 例として「明日の9時から12時まで受付枠を1時間ずつ作り、各枠に2人ずつ配置して」と依頼します。新規枠は `create_session` の `kind: "volunteer"` で作成し、担当者を指定するときは `staff_ids`、残りの必要人数を自動で埋めるときは `auto_fill: true` を指定します。既存枠の空きは `fill_shift` で補えます。枠と具体的な担当者を一つの案に保存し、人数が足りない枠は確認画面に表示します。適用後は同じ会話で変更案の状態を確認できます。

### Open WebUI から変更案を作成する

運営メンバーは `chat.shion1305.com` に Keycloak でサインインし、接続先の環境のスケジューラー管理者として自分の MCP 接続を認可します。利用者ごとに `schedule:stage` を付与します。反映にはレビューリンクから管理者の Apply が必要です。

接続先の GitHub Environment に Open WebUI と同じ `MCP_OPENWEBUI_CLIENT_SECRET` を設定してデプロイします。Open WebUI 0.13 の管理画面では MCP (Streamable HTTP) と OAuth 2.1 (Static) を選択します。

| 設定 | Staging | Production |
| --- | --- | --- |
| MCP URL | `https://stg.lfstaff.shion.dev/mcp` | `https://lfstaff.shion.dev/mcp` |
| Connection ID | `lfstaff-stg` | `lfstaff-prod` |
| OAuth Client ID | `event-scheduler-openwebui` | `event-scheduler-openwebui` |
| Redirect URI | `https://chat.shion1305.com/oauth/clients/mcp:lfstaff-stg/callback` | `https://chat.shion1305.com/oauth/clients/mcp:lfstaff-prod/callback` |

Open WebUI の OIDC ログインとメンバー登録手順は [インスタンスの運用手順](https://github.com/Shion1305/k8s-GitOps/tree/main/openwebui) を参照してください。
