# maskly

[English](README.md) | [日本語](README.ja.md)

Cloudflare Workers、D1、R2、Email Routingで構築する、個人向けの受信専用メールエイリアスです。

## 開発

Node.js 24以降とpnpm 12が必要です。

```sh
corepack enable
pnpm install
pnpm check
```

App Workerを`http://localhost:8787`、Vite UIを`http://localhost:5173`で起動します。それぞれ別のターミナルで実行してください。

```sh
pnpm --filter @maskly/app-worker db:migrate:local
pnpm --filter @maskly/app-worker dev
pnpm --filter @maskly/web dev
```

開発環境のWebアプリは、デフォルトでMSWのAPIモックを使用するため、App Workerなしでも起動できます。実際のWorker APIを使用する場合は、`apps/web/.env.local`で`VITE_API_MOCKING=false`を設定してください。本番ビルドでは、`apps/web/.env.production`によってAPIモックがデフォルトで無効になります。

## URLからサイトエイリアスを作成

masklyのホストで`/aliases?siteUrl=<URLエンコードしたHTTP(S)のURL>`を開くと、確認操作なしで新しいエイリアスを作成します。

```text
/aliases?siteUrl=https%3A%2F%2Fexample.com
```

生成モードは**Site + random**です。サイト名・ラベルをURLから算出し、ドメイン・認証済み転送先・サイト用ランダム文字数・連番にはデフォルト設定を使います。完了ダイアログからコピー・削除ができます。必要な設定がない場合やリクエストに失敗した場合は、修正可能なフォームを表示し、自動再試行はしません。

再読み込みや戻る操作による再実行を防ぐため、作成前に`siteUrl`をURLから取り除きます。元のクエリ付きリンクを再度開くと、同じサイトでも別のエイリアスを作成します。指定サイトへの通信は行いません。

## 本番環境のセットアップ

masklyは2つのCloudflare Workerを使用します。

- `maskly-app`はWebアプリとAPIを提供します。カスタムホスト名で公開し、そのホスト名をCloudflare Accessで保護します。
- `maskly-email`は、エイリアスドメインに届くEmail Routingのcatch-allメールを受信します。こちらも`wrangler.jsonc`で`workers.dev`とプレビューURLを無効化しています。

作業を始める前に、メールドメインをCloudflareへ追加し、DNSゾーンが有効になっていることを確認して、Email Routingを有効にしてください。**Email > Email Routing > Destination addresses**で転送先アドレスをすべて追加し、各アドレスに届く確認メールから認証を完了します。

### 1. Cloudflareの認証を設定する

ローカルからデプロイする場合は、`wrangler login`でWranglerを認証します。以降は保存されたOAuth認証情報が使用されるため、`.env`に`CLOUDFLARE_API_TOKEN`を設定する必要はありません。

GitHub Actionsなどの非対話デプロイ環境では`wrangler login`を使用できません。この場合は、**Cloudflare Dashboard > My Profile > API Tokens > Create Token > Create Custom Token**を開いてデプロイ用トークンを作成します。**Account Resources**を**Include > Specific account > masklyを所有するアカウント**に設定し、次のアカウント権限を追加してください。

| Permission | Access | 用途 |
| --- | --- | --- |
| Workers Scripts | Edit | 2つのWorkerのデプロイとApp Workerのsecret管理 |
| D1 | Edit | データベースマイグレーションの適用 |
| Workers R2 Storage | Edit | 配信失敗メール用バケットのバインディング設定 |

このトークンを非対話デプロイ環境の`CLOUDFLARE_API_TOKEN`に設定します。トークンはデプロイ時にだけ使用され、どちらのWorkerにも保存されません。デプロイスクリプトはEmail RoutingルールやApp Workerのカスタムドメインを作成しないため、この手順ではEmail Routingルールやゾーンに関する権限は不要です。

App Workerが転送先アドレスを同期し、かつ受け入れドメインを検出するには、これとは別に実行時トークンが必要です。同じAPI Tokens画面からもう1つカスタムトークンを作成し、masklyのアカウントに限定して、次のアカウント権限だけを設定してください。

| Permission | Access | 用途 |
| --- | --- | --- |
| Email Routing Addresses | Read | **Sync from Cloudflare**実行時の転送先アドレス一覧取得 |
| Zone | Read | ドメイン同期時のアカウント内ゾーン一覧取得 |
| Email Routing Rules | Read | ドメイン同期時の各ゾーンのcatch-allルール読み取り |

`pnpm deploy:secret`を実行するときに、実行時トークンを`CLOUDFLARE_EMAIL_ROUTING_API_TOKEN`として設定します。このコマンドは、トークンを`maskly-app`にWorker secret `EMAIL_ROUTING_API_TOKEN`として保存します。どちらのデプロイ環境変数も手動でWorkerのバインディングに追加しないでください。

### 2. D1とR2を作成する

masklyにはD1データベースが1つ、R2バケットが1つ必要です。以下では`maskly`と`maskly-failed-mails`を使用しますが、名前は変更できます。

Cloudflare Dashboardから作成するか、Wranglerでログインしてリポジトリのルートから次のコマンドを実行します。

```powershell
pnpm --filter @maskly/app-worker exec wrangler login
pnpm --filter @maskly/app-worker exec wrangler d1 create maskly
pnpm --filter @maskly/app-worker exec wrangler r2 bucket create maskly-failed-mails
```

Wranglerからリソースを`wrangler.jsonc`に追加するか確認された場合は、**No**を選択してください。必要なバインディングは両方のWorkerにすでに定義されています。自動追加してしまった場合は、新しく追加されたエントリを削除し、各Workerの設定に次の既存バインディングだけを残してください。

| リソース | コードが使用するバインディング |
| --- | --- |
| D1データベース | `DB` |
| R2バケット | `FAILED_MAILS` |

Wranglerが出力したD1の`database_id`を控えてください。D1データベース画面から確認することもできます。後続の設定でR2に指定する値はIDではなくバケット名です。リソースを作成しただけではD1のテーブルは作成されません。テーブルはマイグレーションの手順で作成します。

### 3. 拡張機能をビルドしてIDを取得する

App Workerは、設定されたChrome拡張機能のオリジンからだけ拡張機能用APIへのリクエストを許可します。そのため、App Workerの初回デプロイ前に拡張機能IDを確定します。

```powershell
pnpm install
pnpm --filter @maskly/extension build
```

`chrome://extensions`を開いて**Developer mode**を有効にし、**Load unpacked**から`apps/extension/.output/chrome-mv3`を選択します。masklyに表示されたIDを控え、`chrome-extension://<extension-id>`の形式でオリジンを作成します。後からChrome上のIDが変わった場合は、`CHROME_EXTENSION_ORIGIN`を更新してApp Workerを再デプロイしてください。

### 4. デプロイ環境を設定する

コミット済みのテンプレートから、リポジトリのルートに`.env`を作成します。このファイルはGitの対象外であり、コミットしないでください。

```powershell
Copy-Item .env.example .env
```

リソース情報と実行時トークンを設定します。`wrangler login`で保存された認証情報を使用する場合は、`CLOUDFLARE_API_TOKEN`を空のままにするか、その行を削除してください。APIトークンでデプロイする場合にだけ値を設定します。

```dotenv
# wrangler login済みのローカル環境では任意。GitHub Actionsでは必須
CLOUDFLARE_API_TOKEN=
# pnpm deploy:secret実行時に必須: Email Routing Addresses / Zone / Email Routing Rules の Read
CLOUDFLARE_EMAIL_ROUTING_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
CLOUDFLARE_D1_DATABASE_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
CLOUDFLARE_R2_BUCKET_NAME=maskly-failed-mails
CHROME_EXTENSION_ORIGIN=chrome-extension://your-extension-id
```

アカウントIDはCloudflareのアカウント概要から確認できます。ローカルからデプロイする場合、ルートの`.env`にある値がターミナルから継承した環境変数より優先されます。GitHub Actionsでは`.env`が存在しないため、Actionsの環境変数が使用されます。

コミット済みのWorker設定には、意図的にプレースホルダーのアカウント情報が入っています。ルートのデプロイコマンドは`.env`からGit管理外の`.wrangler.generated.json`を生成します。本番環境では、パッケージ単位の`deploy`や`db:migrate:remote`ではなく、必ずルートのデプロイコマンドを使用してください。

### 5. 順番にデプロイする

最初に検証を実行し、その後データベース、App Worker、実行時secret、Email Workerの順にデプロイします。

```powershell
pnpm check
pnpm deploy:db
pnpm deploy:app
pnpm deploy:secret
pnpm deploy:email
```

`pnpm deploy:db`は再実行しても問題ありません。Wranglerは未適用のマイグレーションだけを適用します。`pnpm deploy:secret`は初回デプロイ時と、実行時トークンをローテーションしたときに実行してください。

### 6. App Workerを公開して保護する

両Workerの`workers.dev`とプレビューURLは、それぞれの`wrangler.jsonc`で無効化されています。App Workerには明示的なカスタムホスト名を設定します。

1. **Workers & Pages > maskly-app > Settings > Domains & Routes**を開きます。
2. 同じアカウント内のゾーンから、`maskly.example.com`などの**Custom Domain**を追加します。
3. **Zero Trust > Access controls > Applications**を開き、**Create new application**、**Self-hosted and private > Add public hostname**の順に選択して、同じホスト名を設定します。
4. Webアプリの利用を許可するユーザー用の**Allow**ポリシーを追加し、アプリケーションを作成します。
5. 未認証のブラウザがAccessへリダイレクトされ、許可されたユーザーがWebアプリを開けることを確認します。

同じWorkerに、Accessで保護されていない別ホスト名のルートを追加しないでください。

### 7. 受信メールをルーティングする

`maskly-email`のデプロイ後、次の設定を行います。

1. 対象ドメインの**Email > Email Routing > Routing rules**を開きます。
2. catch-allアドレスを編集し、**Send to a Worker**から`maskly-email`を選択します。
3. catch-allルールを有効にします。

デプロイスクリプトは、このルールを意図的に変更しません。未登録の宛先に届いたメールは、後からmasklyの設定画面で選択するcatch-all転送先に従って処理されます。

### 8. 拡張機能用のAccessを設定する

拡張機能はCloudflare Accessのサービストークンを使用します。これは先ほど作成した2つのAPIトークンとは別の認証情報です。

1. **Zero Trust > Access controls > Service credentials > Service Tokens**を開きます。
2. 拡張機能専用のサービストークンを作成し、適切な有効期限を設定して、**Client ID**と**Client Secret**を控えます。secretが表示されるのは一度だけの場合があります。
3. `maskly-app`のAccessアプリケーションに**Service Auth**ポリシーを追加し、このサービストークンをIncludeルールに指定します。
4. 拡張機能の設定を開き、`https://<app-hostname>/api`、Client ID、Client Secretを入力します。

拡張機能はこれらの認証情報をChrome拡張機能ストレージに保存し、`CF-Access-Client-Id`と`CF-Access-Client-Secret`ヘッダーとして送信します。Client Secretは機密情報として扱ってください。

### 9. 初期設定と配信確認を完了する

1. Accessで保護されたWebアプリを開き、**Settings**へ移動します。
2. **Sync from Cloudflare**をクリックし、認証済みの転送先アドレスが表示されることを確認します。
3. デフォルト転送先と、必要なcatch-all転送先を選択して保存します。新しいサイト別エイリアスを連番で始める場合は、**Alias generation defaults**の**Number site aliases**を有効にします。
4. 必要に応じて、ブロックする送信元メールアドレスまたはドメインを1行に1件ずつ追加します。ドメインを指定すると、そのサブドメインも対象になります。
5. エイリアスを作成し、別のメールボックスからテストメールを送信します。
6. メールが転送され、受信ログに表示されることを確認します。
7. Chrome拡張機能からエイリアスを作成し、Accessポリシー、APIエンドポイント、CORSオリジンが正しいことを確認します。

送信元ブロックはSMTP envelope senderと解析済みの`From`ヘッダーの両方を照合します。どちらかが一致したメールは、WorkerがMIME本文を読み込んだり転送を試みたりする前に拒否されます。

配信失敗メールのビューアでは、受信HTML内の外部画像がデフォルトでブロックされます。配信エラーを調査する場合は、SettingsにあるEmail WorkerメトリクスへのリンクとCloudflare Workerのログを確認してください。

## デプロイの更新

新しいバージョンを取得した後は、依存関係をインストールして検証し、同じ冪等なデプロイ手順を実行します。

```powershell
pnpm install --frozen-lockfile
pnpm check
pnpm deploy:db
pnpm deploy:app
pnpm deploy:secret
pnpm deploy:email
pnpm --filter @maskly/extension build
```

`chrome://extensions`で展開済みの拡張機能を再読み込みします。Accessアプリケーションは、ホスト名、ポリシー、サービストークンを変更した場合にだけ再設定します。Email Routingは、メールドメインまたは対象Workerを変更した場合にだけ再設定します。

## GitHub Actions

### Cloudflareへのデプロイ

`Deploy`ワークフローは`v*`に一致するタグで実行され、**Run workflow**から手動でも実行できます。リポジトリの`production` environment、またはリポジトリ全体に次の値を設定してください。

| 種類 | 名前 |
| --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` |
| Secret | `CLOUDFLARE_EMAIL_ROUTING_API_TOKEN` |
| Variable | `CLOUDFLARE_ACCOUNT_ID` |
| Variable | `CLOUDFLARE_D1_DATABASE_ID` |
| Variable | `CLOUDFLARE_R2_BUCKET_NAME` |
| Variable | `CHROME_EXTENSION_ORIGIN` |

このワークフローは、リポジトリの検証、未適用マイグレーションの適用、2つのWorkerのデプロイ、実行時secretの登録を行います。カスタムドメイン、Accessアプリケーションとポリシー、Email Routingルール、D1/R2の作成、転送先アドレスの認証は、Cloudflare上で手動設定する必要があります。

### 拡張機能のリリース

`Release extension`ワークフローは`v*`に一致するタグでのみ実行されます。タグをバージョンとしてChrome拡張機能をビルドし、自動生成したリリースノート付きのGitHub Releaseを作成して、`maskly-extension-<tag>-chrome.zip`を添付します。Cloudflareへのデプロイは行いません。

Cloudflare側の手動セットアップが完了したら、バージョンタグをpushします。これにより、デプロイと拡張機能リリースの両ワークフローが実行されます。

```sh
git tag v0.1.0
git push origin v0.1.0
```

`Deploy`を手動実行した場合はCloudflareへのデプロイだけを行い、GitHub Releaseは作成しません。
