# maskly

[English](README.md) | [日本語](README.ja.md)

Cloudflare Workers、D1、R2、Email Routingで構築する、個人向けの完全セルフホスト受信専用メールエイリアス管理アプリです。

[主な機能](#主な機能) · [前提条件](#前提条件と対象範囲) · [セルフホスト](#セルフホスト) · [アーキテクチャ](#アーキテクチャ) · [ローカル開発](#ローカル開発)

![maskly Aliases画面](docs/images/aliases.png)

## 主な機能

- **マルチドメイン & 複数転送先対応** — Cloudflare Email Routingのcatch-allドメインを同期し、`(local_part, domain)` 単位でエイリアスを管理。1つのエイリアスに複数の認証済み転送先を指定でき、未登録宛先のcatch-all転送（未設定時は拒否）、ソフト削除からの復元・完全削除、一括操作、CSV/JSONエクスポートに対応します。Disabledは受信拒否、Deletedは未登録宛先と同様にcatch-all対象になります。
- **柔軟な生成モードと連番管理** — `Site + random`（ランダム部の先頭にサイト別連番を付与、例: `example-1a2b@...`、**Numbering** 画面で番号の変更・リセット可能）、`Random`、`Manual` の各モードをサポートします。
- **Chrome拡張機能 & URLクイック作成** — 現在のサイトのアクティブなエイリアス一覧表示、作成・コピー、ドメイン選択、連番プレビュー（`Next #N`）とトグル、編集・ソフト削除をポップアップから実行できます。`/aliases?siteUrl=...` によるワンステップ作成にも対応します。
- **スコープ別のブロックルール** — 送信元アドレス・ドメイン（サブドメイン含む）をSMTP envelope senderと解析済み `From` ヘッダーの両方で照合し、本文読み取り・転送前に拒否します。件名パターンブロックは全体 / **Unregistered（catch-all）** / エイリアス別で設定可能です。
- **受信ログ & 配信失敗インボックス（Failed Inbox）** — 受信履歴を検索・確認し、転送先別の成否を展開表示できます。未登録宛先ログから直接 **Create alias** / **Block recipient** を実行でき、60日超のログは日次Cronで自動削除されます。一部または全転送に失敗したメールは最大25 MiBまでR2へストリーム保存され、サニタイズ済みHTMLのサンドボックスiframe（外部画像は初期無効、読み込み時は `no-referrer`）・添付ファイル・`.eml` ダウンロードで安全に確認できます。
- **Zero Trust対応設計** — 両Workerの `workers.dev` とプレビューURLを既定で無効化しています。公開ホストの保護にはデプロイ時のCloudflare Access設定が必須です。

### URLからサイトエイリアスを作成

masklyのホストで `/aliases?siteUrl=<URLエンコードしたHTTP(S)のURL>` を開くと、確認操作なしで新しいエイリアスを作成します。

```text
/aliases?siteUrl=https%3A%2F%2Fexample.com
```

生成モードは **Site + random** です。サイト名とラベルをURLから自動生成し、認証済みの既定ドメイン・転送先・サイト用ランダム文字数・連番設定を適用します。完了ダイアログからコピー・削除ができます。必要な設定がない場合やリクエストに失敗した場合は、修正可能なフォームを表示し、自動再試行はしません。

再読み込みや戻る操作による再実行を防ぐため、作成前に `siteUrl` をURLから取り除きます。元のクエリ付きリンクを再度開くと、同じサイトでも別のエイリアスを作成します。指定先のサイトへ通信することはありませんが、URL自体はmaskly APIへ送信されD1に保存されるため、クエリに機密情報を含むURLでの利用は避けてください。

## 前提条件と対象範囲

- **受信専用・単一ユーザー前提**: 受信メールの転送専用（送信・返信は非対応）であり、個人・単一テナントでの利用を想定しています（ユーザー別のデータ分離はありません）。
- **Cloudflareアカウント & 独自ドメイン**: Email Routing、D1、R2（R2サブスクリプションの有効化が必要）、Zero Trust Accessを使用します。
- **プラン制限**: 個人利用ならWorkers Freeでも動作し得ますが、大きなメールや多数のルールではCPU時間制限に達する可能性があり、無料枠での恒久運用は保証しません。

## セルフホスト

全体の流れは **D1・R2作成 → Workerとマイグレーションのデプロイ → Custom Domain公開前にCloudflare Accessを設定 → Settingsでドメイン・転送先を初期設定 → Email Routingのcatch-allを `maskly-email` へ切り替え → ドメイン同期と配信確認** です。

詳しい手順は **[本番デプロイ & GitHub Actionsガイド](docs/deployment.ja.md)** を参照してください。

## セキュリティとプライバシー

- **Cloudflare Accessの設定が必須**: `maskly-app` 自体に認証実装はありません。Custom Domainを公開する前に必ずAccessアプリケーションとAllowポリシーを作成し、未保護ルートを追加しないでください。
- **拡張機能の認証とCORSの分離**: 拡張機能には `/api/extension/*` 専用のCloudflare Access **Service Auth** アプリとサービストークン（`credentials: "omit"`）を使用してください。`CHROME_EXTENSION_ORIGIN` はCORSヘッダー制御のみであり、認証機構ではありません。拡張機能は対象APIオリジンのホスト権限を動的に要求し、アクティブタブURL取得のため `tabs` 権限を使用します。
- **データ保持方針**: すべての転送に成功したメールの本文は保存せず、メタデータログのみ記録します（日次Cronで60日超を削除）。R2に本文を保存するのは一部または全転送に失敗した場合のみです。Failed InboxのR2本文・添付キャッシュ・復旧用sidecarは**自動削除されない**ため、R2バケットは必ず非公開を維持してください。
- **URLの取り扱い**: 拡張機能および `/aliases?siteUrl=...` は対象URLをmaskly APIへ送信・D1保存します。クエリ文字列にトークン等の機密情報を含むURLでの作成は避けてください。

## アーキテクチャ

```mermaid
flowchart LR
  Sender["受信メール"] --> ER["Cloudflare Email Routing"]
  ER --> EmailWorker["maskly-email (Email Worker)"]
  EmailWorker -->|"認証済みアドレスへ転送"| Dest["転送先メールボックス"]
  EmailWorker --> D1[("Cloudflare D1")]
  EmailWorker -->|"一部・全転送失敗時に保存"| R2[("Cloudflare R2")]

  Browser["Web UI / Chrome拡張機能"] --> Access["Cloudflare Access"]
  Access --> AppWorker["maskly-app (App Worker)"]
  AppWorker --> D1
  AppWorker --> R2
  AppWorker -->|"ドメイン・転送先の同期"| CFAPI["Cloudflare API"]
```

| パス | 概要 |
| --- | --- |
| `apps/web` | React + Vite製の管理UI（開発時はデフォルトでMSWモックを使用） |
| `apps/app-worker` | Hono APIおよび静的アセット配信Worker（`maskly-app`） |
| `apps/email-worker` | Email Routing受信処理Worker（`maskly-email`） |
| `apps/extension` | WXT製のChrome拡張機能（MV3） |
| `packages/shared` | 共有型定義・バリデーション・ユーティリティ |
| `migrations/` | Cloudflare D1用SQLマイグレーション |

## ローカル開発

要件: **Node.js 24以降**（Node.js 24推奨。Node.js 25以降はCorepack非同梱）、**pnpm 12.0.0**

### Cloudflareアカウント不要でUIだけ試す（MSWモック）

開発環境ではデフォルトでMSWのAPIモックが有効なため、2コマンドですぐ全画面を試せます。

```sh
pnpm install
pnpm --filter @maskly/web dev
```

<details>
<summary>ローカルのApp Workerと接続して開発する / チェック・pre-commitシークレットスキャン</summary>

Corepackが未有効の場合（Node.js 25以降では `pnpm@12.0.0` を直接導入してください）:

```sh
corepack enable
pnpm install
pnpm check
```

`apps/app-worker/wrangler.jsonc` が `../web/dist` を参照するため、初回起動前にWebアプリをビルドし、ローカルD1マイグレーションを適用してから別々のターミナルで起動します。

```sh
pnpm --filter @maskly/web build
pnpm --filter @maskly/app-worker db:migrate:local
pnpm --filter @maskly/app-worker dev
pnpm --filter @maskly/web dev
```

MSWの代わりに `http://localhost:8787` へ接続する場合は、`apps/web/.env.local` に `VITE_API_MOCKING=false` を設定してください。ローカル環境でCloudflareのドメイン・転送先同期も試す場合は、`apps/app-worker/.dev.vars` に `EMAIL_ROUTING_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` を設定します。本番ビルドでは `apps/web/.env.production` によりモックが無効化されます。

#### コミット時のシークレットスキャン（任意）

`pnpm install` 時にLefthookがセットアップされ、`git commit` 時にステージ済みの差分を `gitleaks` でスキャンします。[mise](https://mise.jdx.dev/) を利用している場合は [mise.toml](mise.toml) から導入できます。

```sh
mise install
```

ローカルに `gitleaks` が入っていない場合は警告を表示してスキップします。

</details>

## ドキュメント

- [本番デプロイ & GitHub Actionsガイド](docs/deployment.ja.md) — Cloudflareの初期設定、D1/R2作成、Access設定、拡張機能の導入、更新手順、リリースワークフロー
- [Email Worker の障害耐性・ベンチマーク（英語）](apps/email-worker/README.md) — R2保存の保証、リカバリ用サイドカー、ローカルCPUベンチマーク

## ライセンス

[MIT](LICENSE)
