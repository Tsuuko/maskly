# AGENTS.md

このリポジトリで作業するコーディングエージェント向けのガイドです。

## コミットメッセージ

このリポジトリは [Conventional Commits](https://www.conventionalcommits.org/) に従います。

フォーマット: `<type>(<scope>): <subject>`

- **type**（必須）: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `ci`, `chore` のいずれか。
- **scope**（任意）: 対象となるパッケージや領域。モノレポのアプリやツールに合わせて
  `web`, `extension`, `email`, `app`, `inbox`, `deploy`, `deps`, `ci`, `settings`,
  `database` などを使います。複数パッケージにまたがる場合は scope を省略します
  （例: `feat: bulk select and delete aliases`）。
- **subject**（必須）: 小文字で始まる短い説明。命令形（「added」「adds」ではなく「add」）で書き、
  末尾にピリオドは付けません。

subject の先頭は小文字にしてください。また、明示的に求められない限り、co-author や
「Generated with」のようなトレーラーは付けないでください。

このリポジトリでの実例:

```
feat(web): auto-fill site name and label from URL
feat: bulk select and delete aliases
fix(extension): align alias address with labels
refactor: rename latestNumber to nextNumber across numbering API
fix(deps): resolve Dependabot vulnerabilities
```
