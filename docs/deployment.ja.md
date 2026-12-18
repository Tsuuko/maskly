# 本番デプロイガイド

[English](deployment.md) | [日本語](deployment.ja.md) | [← READMEに戻る](../README.ja.md)

## 概要

masklyは2つのCloudflare Workerを使用します。

- `maskly-app` はWebアプリとAPIを提供します。カスタムホスト名で公開し、Cloudflare Accessで保護します（`maskly-app` 自体に認証実装はありません）。
- `maskly-email` はEmail Routingのcatch-allメールを受信します。両Workerとも `wrangler.jsonc` で `workers.dev` とプレビューURLを無効化しています。

## 前提条件

- **ローカル環境**: Node.js 24以降（Node.js 24推奨。Node.js 25以降はCorepack非同梱）、**pnpm 12.0.0**
- **Cloudflareアカウント**:
  - 対象メールドメインのDNSゾーンが有効で、**Email Routing** が有効化されていること
  - **R2** が有効化されていること（有効化にはCloudflareへの支払い方法登録が必要）
  - `maskly-app` を保護するための **Zero Trust Access** が利用可能であること
  - 個人利用ならWorkers Freeでも動作し得ますが、大きなメールや複雑なルールではCPU時間制限に達する可能性があり、無料枠での恒久運用は保証しません
- **転送先アドレス**: **Email > Email Routing > Destination addresses** で転送先アドレスをすべて追加し、確認メールから認証を完了しておくこと
- **catch-allルールはまだ切り替えない**: 初期設定完了前にメールを受信すると拒否されるため、Email Routingのcatch-all切り替えは手順8で行います
- **単一ユーザー前提**: Accessポリシーで許可された利用者は、同じ設定・エイリアス・ログ・Failed Inboxを共有します

---

## 1. 依存関係のインストールとCloudflare認証

Wranglerやデプロイスクリプトを使えるようにするため、最初に依存関係をインストールします。

```sh
corepack enable   # Node.js 25以降では pnpm@12.0.0 を直接導入してください
pnpm install --frozen-lockfile
```

### デプロイ用認証

ローカルからデプロイする場合は、`wrangler login` で認証します。保存されたOAuth認証情報が使われるため、`.env` の `CLOUDFLARE_API_TOKEN` は不要です。

```sh
pnpm --filter @maskly/app-worker exec wrangler login
```

GitHub Actionsなどの非対話環境では `wrangler login` を使えません。**Cloudflare Dashboard > My Profile > API Tokens > Create Token > Create Custom Token** から、**Account Resources: Include > Specific account > masklyを所有するアカウント** を指定してデプロイ用トークンを作成してください。

| Scope | Permission | Access | 用途 |
| --- | --- | --- | --- |
| Account | Workers Scripts | Edit | 2つのWorkerのデプロイとApp Workerのsecret管理 |
| Account | D1 | Edit | データベースマイグレーションの適用 |
| Account | Workers R2 Storage | Edit | 配信失敗メール用バケットのバインディング設定 |

このトークンを非対話環境の `CLOUDFLARE_API_TOKEN` に設定します（デプロイ時のみ使用され、Workerには保存されません）。

### 実行時トークン（ドメイン・転送先同期用）

App Workerが認証済み転送先一覧と受け入れドメインを同期するため、別途読み取り専用のカスタムトークンを作成します。対象リソースは以下2つを両方指定してください。

- **Account Resources**: **Include > Specific account > masklyを所有するアカウント**
- **Zone Resources**: **Include > All zones from an account**（または対象メールドメインのゾーン）

権限は次の3つだけを設定します。

| Scope | Permission | Access | 用途 |
| --- | --- | --- | --- |
| Account | Email Routing Addresses | Read | **Sync from Cloudflare** 実行時の転送先アドレス一覧取得 |
| Zone | Zone | Read | ドメイン同期時のアカウント内ゾーン一覧取得 |
| Zone | Email Routing Rules | Read | ドメイン同期時の各ゾーンのcatch-allルール読み取り |

`pnpm deploy:secret` 実行時に `CLOUDFLARE_EMAIL_ROUTING_API_TOKEN` として設定します。このコマンドは `maskly-app` にWorker secret `EMAIL_ROUTING_API_TOKEN` として保存します。どちらのトークンも通常のWorkerバインディングには手動追加しないでください。

## 2. D1とR2を作成する

D1データベース1つとR2バケット1つを作成します（以下では `maskly` と `maskly-failed-mails` を使用しますが変更可能です）。R2バケットは必ず非公開のままにしてください。

Cloudflare Dashboardまたはリポジトリルートから作成します。

```sh
pnpm --filter @maskly/app-worker exec wrangler d1 create maskly
pnpm --filter @maskly/app-worker exec wrangler r2 bucket create maskly-failed-mails
```

Wranglerから `wrangler.jsonc` への追加を確認された場合は **No** を選択してください。必要なバインディングはすでに定義済みです。

| リソース | コードが使用するバインディング |
| --- | --- |
| D1データベース | `DB` |
| R2バケット | `FAILED_MAILS` |

D1の `database_id`（UUID）とR2のバケット名（IDではなく名前）を控えます。D1テーブルは手順5のマイグレーションで作成されます。

## 3. Chrome拡張機能のオリジンを準備する（任意）

`CHROME_EXTENSION_ORIGIN` は `/api/extension/*` のCORSレスポンスヘッダーを制御します（**認証機構ではありません**。認証は手順10のAccessで行います）。設定生成スクリプトは `pnpm deploy:db` を含む全デプロイコマンドで空値を許可しないため、以下のいずれかを選びます。

- **最初から拡張機能を使う場合**:
  - GitHub Releasesから `maskly-extension-<tag>-chrome.zip` を展開するか、ソースから `pnpm --filter @maskly/extension build` を実行します（出力先: `apps/extension/.output/chrome-mv3`）。
  - `chrome://extensions` で **Developer mode** を有効にし、**Load unpacked** から拡張ディレクトリを読み込みます。
  - 表示されたIDを控え、`chrome-extension://<extension-id>` を作成します。
- **拡張機能の導入を後回しにする場合**:
  - 暫定値として `CHROME_EXTENSION_ORIGIN=chrome-extension://unused` を設定し、手順10をスキップして進めます。後から導入する際に実IDへ更新（GitHub Actions利用時はリポジトリ変数も更新）して `pnpm deploy:app` を再実行してください。

## 4. デプロイ環境を設定する

テンプレートからルートに `.env` を作成します（Git無視対象です。コミットしないでください）。

```sh
cp .env.example .env
# PowerShell: Copy-Item .env.example .env
```

リソース情報と実行時トークンを記入します。`wrangler login` を使う場合は `CLOUDFLARE_API_TOKEN` を空にするか削除します。

```dotenv
# wrangler login済みのローカル環境では任意。GitHub Actionsでは必須
CLOUDFLARE_API_TOKEN=
# pnpm deploy:secret 実行時に必須
CLOUDFLARE_EMAIL_ROUTING_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
CLOUDFLARE_D1_DATABASE_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
CLOUDFLARE_R2_BUCKET_NAME=maskly-failed-mails
CHROME_EXTENSION_ORIGIN=chrome-extension://your-extension-id
```

ローカルデプロイでは `.env` がシェルの環境変数より優先されます。ルートのデプロイコマンドは `.env` からGit管理外の `.wrangler.generated.json` を生成するため、本番デプロイには必ずルートコマンドを使用してください。

## 5. 検証して順番にデプロイする

```sh
pnpm check
pnpm deploy:db
pnpm deploy:app
pnpm deploy:secret
pnpm deploy:email
```

`pnpm deploy:db` は未適用マイグレーションのみ実行されるため再実行しても安全です。`pnpm deploy:secret` は初回デプロイ時と実行時トークンのローテーション時に実行します。

## 6. 先にCloudflare Accessを設定してからCustom Domainを公開する

`maskly-app` には独自の認証機能がないため、UIや `/api/*` が一瞬でも未認証で公開されないよう、**先にAccessを設定してから** Custom Domainを追加します。

1. 同じCloudflareアカウント内のゾーンで公開ホスト名（例: `maskly.example.com`）を決めます。
2. **Zero Trust > Access controls > Applications** で **Create new application > Self-hosted** を選び、公開ホスト名に `maskly.example.com` を設定します。
3. masklyの利用を許可するユーザー向けの **Allow** ポリシーを追加して保存します。
4. **Workers & Pages > maskly-app > Settings > Domains & Routes** で `maskly.example.com` を **Custom Domain** として追加します。
5. 未認証ブラウザ（または `curl`）で `https://maskly.example.com/` と `https://maskly.example.com/api/settings` の両方がAccessに保護・リダイレクトされること、許可ユーザーがアプリを開けることを確認します。

同じWorkerにAccess未保護の別ルートや別ホスト名を追加しないでください。

## 7. メール切り替え前にSettingsで初期設定する

設定前にcatch-allを有効化すると、未登録ドメインは `DOMAIN_NOT_ACCEPTED`、catch-all未設定は `CATCH_ALL_NOT_CONFIGURED` で拒否され **Failed Inbox** にも保存されません。先に管理画面で初期設定を済ませます。

1. Accessで保護されたWebアプリを開き、**Settings** へ移動します。
2. **Email domains** で **Add domain** をクリックし、利用するメールドメインを手動追加します。
3. **Destinations** で **Sync from Cloudflare** をクリックし、認証済みの転送先アドレスが表示されることを確認します。
4. デフォルトドメイン、デフォルト転送先、必要なcatch-all転送先を選択して保存します。
   - **Alias generation defaults** の **Number site aliases** を有効にすると、サイト別エイリアスのランダム部先頭にサイト別の連番が付与されます（例: `example-1a2b@...`）。
5. 必要な既存エイリアスの作成や、**Blocking** 画面での送信元・件名ブロック設定も必要に応じて先に登録します。

## 8. Email Routingのcatch-allを `maskly-email` に切り替える

初期設定ができたら、受信メールをWorkerへ切り替えます。

1. 各メールドメインの **Email > Email Routing > Routing rules** を開きます。
2. **Catch-all address** を編集し、**Send to a Worker** から `maskly-email` を選択します。
3. catch-allルールを有効にします。

デプロイスクリプトは意図的にEmail Routingルールを変更しません。

## 9. ドメイン同期と配信を確認する

1. **Settings > Email domains** に戻り、**Sync from Cloudflare** をクリックします。catch-allが `maskly-email` を指していることでドメインが **verified** 状態になります（`/aliases?siteUrl=...` の自動作成にはverifiedな既定ドメインが必要です）。
2. 外部メールボックスから登録済みエイリアスへテストメールを送り、転送と **Receive Logs** への記録を確認します。
3. 未登録宛先へテストメールを送り、catch-all転送（または拒否）が期待どおり動作することを確認します。

### 運用上の注意

- **送信元ブロック**: SMTP envelope senderと解析済み `From` ヘッダーの両方を照合し、本文読み取りや転送の前に `setReject()` で拒否します。
- **Disabled と Deleted の違い**: **Disabled** エイリアスは受信拒否されますが、**Deleted**（および完全削除済み）エイリアスは未登録宛先と同様にcatch-all対象になります。
- **データ保持とプライバシー**: 日次Cron（`17 3 * * *`）が60日超の `receive_logs` を自動削除します。一方、**Failed Inbox** のR2本文・添付キャッシュ・復旧用sidecarは**自動削除されない**ため、R2バケットは非公開を維持し、不要な失敗メールは手動で整理してください。**Failed Inbox** の外部画像は初期無効で、手動読み込み時は `no-referrer` が付与されます（外部ホストへのアクセス自体は発生します）。配信障害の調査にはサイドバーの **Email Metrics** リンクとCloudflare Workerログを利用してください。

## 10. Chrome拡張機能用のAccessを設定する（任意）

サービストークンが漏洩しても管理UIや `/api/settings` 等へ到達できないよう、ホスト全体ではなく **`/api/extension/*` 専用の Service Auth アプリ** を分けて作成することを推奨します（Cloudflare Accessはより具体的なパス指定のアプリを優先評価します）。

1. **Zero Trust > Access controls > Service credentials > Service Tokens** で拡張機能用のサービストークンを作成し、**Client ID** と **Client Secret** を控えます（secretは1回のみ表示される場合があります）。
2. **Zero Trust > Access controls > Applications** で2つ目の **Self-hosted** アプリを作成し、ホスト名 `<app-hostname>`・パス `/api/extension/*` を指定します。
3. 作成したサービストークンをIncludeする **Service Auth** ポリシーを追加します。
4. 手順3で `chrome-extension://unused` を使っていた場合は、拡張機能を読み込んでIDを取得し、`.env`（およびGitHub Actions変数）の `CHROME_EXTENSION_ORIGIN` を更新して `pnpm deploy:app` を再実行します。
5. 拡張機能のポップアップを開いて **Connection** を展開し、**API endpoint**（`https://<app-hostname>/api`）、**Access client ID**、**Access client secret** を入力して **Save** をクリックし、Chromeのホスト権限許可ダイアログを承認します。
6. ポップアップからテストエイリアスを作成し、Accessポリシー・サービストークン・CORSヘッダーが正しく機能することを確認します。

拡張機能は認証情報をChrome拡張機能ストレージに保存し、`CF-Access-Client-Id` / `CF-Access-Client-Secret` ヘッダーを `credentials: "omit"` で送信します。Client Secretは機密情報として扱ってください。

---

## デプロイの更新

新しいバージョンを取得した後、依存関係をインストール・検証し、同じ冪等なデプロイ手順を実行します。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm deploy:db
pnpm deploy:app
pnpm deploy:secret
pnpm deploy:email
pnpm --filter @maskly/extension build
```

拡張機能を使っている場合は `chrome://extensions` で再読み込みします。Accessはホスト名・ポリシー・サービストークン変更時のみ、Email Routingはメールドメインや対象Worker変更時のみ再設定してください。

---

## GitHub Actions

### Cloudflareへのデプロイ

`Deploy` ワークフローは `v*` に一致するタグのpush、または手動の **Run workflow** で実行されます。リポジトリの `production` environment（またはリポジトリ全体）に次の値を設定してください。

| 種類 | 名前 |
| --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` |
| Secret | `CLOUDFLARE_EMAIL_ROUTING_API_TOKEN` |
| Variable | `CLOUDFLARE_ACCOUNT_ID` |
| Variable | `CLOUDFLARE_D1_DATABASE_ID` |
| Variable | `CLOUDFLARE_R2_BUCKET_NAME` |
| Variable | `CHROME_EXTENSION_ORIGIN` |

このワークフローはリポジトリ検証、未適用D1マイグレーションの適用、2つのWorkerデプロイ、実行時secretの登録を行います。カスタムドメイン、Accessアプリケーションとポリシー、Email Routingルール、D1/R2作成、転送先認証はCloudflare上での手動設定です。

### 拡張機能のリリース

`Release extension` ワークフローは `v*` に一致するタグで実行されます。タグから数値バージョンを解析してChrome拡張機能をビルドし（`v0.1.0` のようなセマンティック形式を推奨。非数値形式は `0.0.0` に正規化されます）、自動生成したリリースノート付きGitHub Releaseへ `maskly-extension-<tag>-chrome.zip` を添付します。

`Deploy` と `Release extension` はタグpush時に**独立して並列実行**されるため、Cloudflareへのデプロイが失敗しても拡張機能のリリース自体は公開され得ます。

```sh
git tag v0.1.0
git push origin v0.1.0
```

`Deploy` を手動実行した場合はCloudflareへのデプロイのみを行い、GitHub Releaseは作成しません。
