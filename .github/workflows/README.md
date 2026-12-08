# Cloudflare Workers デプロイ

| GitHub イベント | 動作 |
|---|---|
| Pull request | Node 24 で型検査・テスト・OpenNext ビルド。ローカル D1/R2 を使い 登録と権限をテストし、HTTP 経由で日程、Excel・ZIP 出力、写真のアクセス制御を検証 |
| main の Worker・ワークフロー変更 | staging をデプロイ |
| Release の公開 | リリースのコミットを production にデプロイ |
| Deploy to Cloudflare の手動実行 | 選択した ref と環境をデプロイ |

## Shion のアカウントと GitHub の設定

Cloudflare ダッシュボードでデプロイ先のアカウント ID を確認し、workers.dev サブドメインと R2 を有効にします。Workers の CPU 制限は、大会データでの自動配置や写真入り Excel 作成に必要な処理時間に合わせてください。

GitHub の **Settings → Environments** で `staging` と `production` のそれぞれに設定します。

| 種類 | 名前 | 値 |
|---|---|---|
| Variable | `CLOUDFLARE_ACCOUNT_ID` | Shion の対象アカウント ID |
| Secret | `CLOUDFLARE_API_TOKEN` | このアカウントの Workers Scripts、D1、Workers R2 Storage に編集権限を持つ API トークン |
| Secret | `INITIAL_ADMIN_EMAIL` | 最初の管理者のメールアドレス。名簿が空の環境を初めてデプロイする時に使用 |
| Variable | `AUTH_EMAIL_FROM` | 登録リンクの送信元 `noreply@lfstaff.shion.dev` |
| Variable | `APP_ORIGIN` | 任意。登録リンク・LINE コールバックに使う公開 URL。既定値はこの Worker の HTTPS workers.dev URL。カスタムドメインを使う場合は先に Worker へ割り当てる |
| Variable | `FIREBASE_PROJECT_ID` / `FIREBASE_API_KEY` | Google 用の Firebase ウェブアプリ設定の `projectId` と `apiKey` |
| Variable | `GA_MEASUREMENT_ID` | production 専用。GA4 ウェブストリームの測定 ID（`G-…`）。未設定時は計測を無効にする |
| Variable | `FIREBASE_AUTH_DOMAIN` | 任意。既定値は `<projectId>.firebaseapp.com` |
| Variable | `OAUTH_GITHUB_CLIENT_ID` | GitHub OAuth App の Client ID |
| Secret | `OAUTH_GITHUB_CLIENT_SECRET` | 同じ GitHub OAuth App の Client secret |
| Variable | `LINE_CHANNEL_ID` | LINE を使う場合。LINE Login チャネルの Channel ID |
| Secret | `LINE_CHANNEL_SECRET` | LINE を使う場合。同じチャネルの Channel secret |
| Variable / Secret | `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | シフト開始前の通知を有効にする環境で設定する Web Push の鍵ペア。公開鍵は Variable、秘密鍵は Secret |
| Variable | `VAPID_SUBJECT` | 任意。Push サービスに提示する運営者の連絡先を `mailto:担当者のアドレス` または HTTPS の URL で指定。既定値は `mailto:<AUTH_EMAIL_FROM>` |

Web Push の鍵は環境ごとに一度生成し、以後のデプロイでも同じペアを使用します。たとえば `npx web-push generate-vapid-keys` で生成できます。ローカルでは開発用の別のペアを `web/.dev.vars` に設定します。鍵を変更した場合は各端末で再登録が必要です。

旧設定 `FIREBASE_GITHUB_ENABLED=1` の環境では、直接 OAuth の Client ID と Client secret が揃うまでデプロイを停止します。移行後はこの旧変数を削除できます。

`INITIAL_ADMIN_EMAIL` はデプロイジョブが D1 に最初の管理者を登録する際にだけ読みます。既存の名簿があれば、シークレットを削除・変更しても管理者の追加や権限変更は発生しません。2人目以降の管理者は管理画面で追加できます。

ジョブは検証済みバンドルを受け取り、対象アカウントの `event-scheduler-staging` または `event-scheduler-production` に `-v2` を付けた D1 と、Worker 名に `-storage` を付けた R2 バケットを検索します。初回は作成し、以降は既存のものを再使用します。D1 に未適用のマイグレーションを実行し、名簿が空なら管理者を1人追加してから Worker・アセット・LINE を利用する場合のシークレットを配置します。最後に実 URL の `/api/health` で Worker と D1 の応答を検証します。各環境の URL は Actions の deployment に表示されます。

## スタッフ個別ログインの準備

| GitHub 環境 | Worker | `APP_ORIGIN` | LINE の Callback URL |
|---|---|---|---|
| staging | `event-scheduler-staging` | `https://stg.lfstaff.shion.dev` | `https://stg.lfstaff.shion.dev/auth/line-callback` |
| production | `event-scheduler-production` | `https://lfstaff.shion.dev` | `https://lfstaff.shion.dev/auth/line-callback` |

1. **ドメインを Worker に割り当てる。** Cloudflare ダッシュボードで各 Worker の **Settings → Domains & Routes** から表のホスト名を Custom Domain として割り当てます。DNS と証明書が有効になったら各ホストの `/api/health` が `{"status":"ok"}` を返すことを確認します。このワークフローは割り当て済みのドメインを維持し、デプロイ後に `APP_ORIGIN` のヘルスチェックを実行します。[Cloudflare の Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
2. **メールの送信元を有効にする。** Cloudflare の **Compute → Email Service → Email Sending → Onboard Domain** で Cloudflare DNS のドメインを選び、指定された DNS レコードの検証を完了します。送信ドメインは `lfstaff.shion.dev`、両環境の `AUTH_EMAIL_FROM` は `noreply@lfstaff.shion.dev` です。Workers Free では Cloudflare 上で確認済みの宛先へ送れます。管理者が名簿に追加した任意の宛先にメールを送るには Workers Paid が必要です。[Cloudflare の送信設定](https://developers.cloudflare.com/email-service/get-started/send-emails/)・[プランごとの宛先制限](https://developers.cloudflare.com/email-service/)
3. **外部ログインを設定する（任意）。** メールだけでも運用できます。スタッフがプロフィール設定で連携できるように、利用するサービスを設定します。
   - **Google** — Firebase プロジェクトにウェブアプリを追加し、コンソールの **Authentication → Sign-in method** で Google を有効にします。**Authentication → Settings → Authorized domains** に対象環境のホスト名 (`stg.lfstaff.shion.dev` または `lfstaff.shion.dev`) を追加し、ウェブアプリ設定の `projectId`、`apiKey` を GitHub 環境変数に転記します。Google ログインには Firebase のウェブ SDK を使用します。[Firebase の Google ログイン](https://firebase.google.com/docs/auth/web/google-signin)
   - **GitHub** — GitHub OAuth App の **Authorization callback URL** に `http://localhost:3000/auth/github-callback`、`https://stg.lfstaff.shion.dev/auth/github-callback`、`https://lfstaff.shion.dev/auth/github-callback` を登録します。個人情報の読み取り権限やリポジトリの権限を追加する必要はありません。同じ Client ID と Client secret を local では `web/.dev.vars` に、staging・production では上表の GitHub Actions の環境変数と環境シークレットに設定します。Worker が GitHub の認証コードを交換し、GitHub のユーザー ID で本人を照合します。既存のスタッフはプロフィール設定から連携できます。[GitHub OAuth App の登録](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
   - **LINE** — LINE Developers コンソールでプロバイダーと **LINE Login** チャネルを作成し、アプリタイプに **Web app** を設定します。**LINE Login** タブの Callback URL に表の対象環境の Callback URL を登録します。権限は `openid` を使い、スタッフのメール確認は登録リンクで行います。開発中はチャネルの Admin と Tester が利用でき、全スタッフが利用する際にはチャネルを公開します。[LINE Login の設定](https://developers.line.biz/en/docs/line-login/getting-started/)・[コールバック URL の登録](https://developers.line.biz/en/docs/line-login/integrate-line-login/)
4. **最初の管理者を登録する。** GitHub の Environment Secret `INITIAL_ADMIN_EMAIL` に管理者のメールアドレスを登録してデプロイします。完了後は本人が `/login` の「メールアドレスでログイン」にそのアドレスを入力し、届いたリンクでログインします。`/profile` で外部アカウントを連携すると、次回から「連携したアカウントでログイン」でも利用できます。
5. **名簿を登録する。** 管理者が `/accounts` でスタッフまたは他の管理者のメールアドレスと権限を追加します。各自に `/login` を案内します。参加可否・権限・外部アカウントとの関連は D1 が管理します。

D1 の初期スキーマは `web/migrations/0001_initial.sql` です。環境を切り替える際は、新しい D1 にスキーマと名簿・日程を投入し、件数・アドレスの所有者・外部キーを照合してから Worker のバインディングを切り替えます。以前の D1 は元の Worker と組み合わせて切り戻せます。切り替え後はログインし直してください。

## 保存済みの SQLite とファイルを取り込む

現行スキーマの `scheduler.db` と関連ファイルから、空のイベントにデータを取り込めます。ログイン情報や環境固有の認証設定は別途、対象環境で管理します。`DATA_COPY` には同じ時点のデータをまとめたディレクトリの絶対パスを指定します。写真・会場地図は `uploads/`、バックアップは `backups/`、公開スナップショットは `public_snapshots/` に置き、履歴の `metadata.json` も一緒に用意します。

1. 対象環境へデプロイして D1 のスキーマと最初の管理者を作成します。初回の管理者ログインでイベントの初期データが作られるため、取り込みはログイン前に行います。
2. 作業マシンで対象環境の `CLOUDFLARE_ACCOUNT_ID` と `CLOUDFLARE_API_TOKEN` を設定します。`SQL_OUT` には非公開ディレクトリ内の新しい SQL ファイルの絶対パスを指定します。SQL にはイベント設定や個人情報が含まれます。
3. リポジトリのルートから次の例を実行します。`staging` で件数と画像を確認してから、必要に応じて同じ手順を `production` に適用します。

```sh
(cd web && npm ci && node scripts/prepare-cloudflare.mjs staging --storage-only)
python3 scripts/export_d1.py "$DATA_COPY/scheduler.db" "$SQL_OUT"
python3 scripts/import_objects.py "$DATA_COPY" --config web/wrangler.deploy.json
(cd web && npx --no-install wrangler d1 execute DB --config wrangler.deploy.json --remote --file "$SQL_OUT")
python3 scripts/import_objects.py "$DATA_COPY" --config web/wrangler.deploy.json --apply-remote
```

SQL は空のイベントテーブルに一度だけ取り込みます。R2 への転送は同じ保存データから再実行でき、転送完了後に D1 に履歴が登録されます。取り込み後は元のデータとセッション数・スタッフ数・配置数を照合し、ログイン名簿で各スタッフとの関連付けを設定してください。

現行形式（v6）のイベント ZIP を復元すると、同じ復元キーを持つスタッフは現在のログイン名簿との対応を維持します。対応のないスタッフは管理者が `/accounts` で確認します。

## 切り戻し

互換性のある以前の Worker は Cloudflare の Worker バージョンから再配置できます。コードの切り戻しと D1 の復元は別操作です。データの復元時は書き込みを止め、対象時刻の D1 と R2 オブジェクトを揃えて検証します。

### 0009 適用後に v2.0.8 へ戻す場合

1. リリース前に画像付きの完全バックアップ（v6）をダウンロードし、履歴の保持期間とは別に保管します。切り戻し時は対象環境の Worker バージョン ID と D1 が一致すること、`0009_legacy_staffing_writes.sql` が適用済みであることを確認します。0008 のみの状態では、旧 Worker で必要人数を減らす操作が失敗する場合があります。
2. 対象環境の Worker を検証済みの v2.0.8 に切り替えます。D1 と R2 はそのまま使います。英語対応人数は編集しなければ保持されます。旧画面で必要人数を英語対応人数より少なくすると新しい定員まで縮小し、旧チェックボックスを変更すると従来の 0/1 人の扱いに戻ります。
3. 復帰時は同じ D1 と R2 に新版 Worker を再配置し、必要人数・英語対応人数、配置、希望順位を照合します。ZIP の復元が必要なら新版の復元機能を使います。v2.0.8 のインポーターは複数人の英語対応人数を扱えず、画像なしの v7 にも対応していません。

隔離環境でのリハーサルは `cd web && node --import tsx --test tests/release/rollback.test.ts` で再実行できます。v2.0.8 のコミットを含むチェックアウトを使用してください。テストは一時的なローカル D1 と R2 に新旧の API ハンドラーを順に接続し、マイグレーション前後の保存値、旧画面と同じ個別・一括更新、旧版が出力した ZIP の新版での復元を確認します。
