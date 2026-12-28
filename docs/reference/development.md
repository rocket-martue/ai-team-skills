# このリポジトリを直す人向け

[README](../../README.md) の「中身」「このリポジトリで打つチェックコマンド」から移した、このリポジトリを直すときの話。

## `template-versions.json` の `sha256`

`template-versions.json` の `sha256` は、ひな形からそのファイル自身の印の行だけを除き、改行を LF にそろえた中身のハッシュ（コンテナの節の印は中身として数える）。**ひな形の中身を変える PR では、ひな形の印の行と `version` を1つ上げ、`sha256` を直す。** 表記だけの直しで、写し直してもらうほどでなければ、版は上げずに `sha256` だけ直してよい（PR の本文にそう書く）。`scripts/test-template-versions.mjs` が、印と `version` が同じか、中身が `sha256` と同じかを見て、違えば落ちる（新しい `sha256` も出す）。落ちたら、版を上げるか `sha256` だけ直すかを選ぶ

## チェックコマンド

触ったファイルに当たるものだけ打つ（`.md` だけの直しなら、打つものは無い。ただし、下の表の `repo-files/codex/AGENTS.md`・`repo-files/docs/team/Ganesha.md` を除く）。

| 触ったもの | 打つもの |
| --- | --- |
| `repo-files/codex/AGENTS.md`・`repo-files/docs/team/Ganesha.md`・`plugins/ai-team/template-versions.json` | `node plugins/ai-team/scripts/test-template-versions.mjs`（版を上げるか `sha256` だけ直すかは、落ちたときの文のとおり） |
| `repo-files/claude/settings.json`・`plugins/ai-team/hooks/guard-code-edit.mjs`・`hooks/ai-team-config.mjs`・`hooks/hooks.json` | `node plugins/ai-team/hooks/test-guard-code-edit.mjs` |
| `plugins/ai-team/hooks/guard-bash.mjs`・`hooks/hooks.json` | `node plugins/ai-team/hooks/test-guard-bash.mjs` |
| `plugins/ai-team/hooks/session-start.mjs`・`plugins/ai-team/docs/team-rules.md`（1万文字の上限） | `node plugins/ai-team/hooks/test-session-start.mjs` |
| `plugins/ai-team/skills/codex/scripts/`・`hooks/ai-team-config.mjs` | `node plugins/ai-team/skills/codex/scripts/test-invoke-codex.mjs` |
| `plugins/ai-team/scripts/`・`hooks/ai-team-config.mjs` | `node plugins/ai-team/scripts/test-adversary-diff.mjs` と `node plugins/ai-team/scripts/test-review-paths-check.mjs` |
| `.claude-plugin/`・`plugins/ai-team/.claude-plugin/`・スキルやエージェントの追加・名前の変更 | `claude plugin validate .` と `claude plugin validate plugins/ai-team` |

- `claude plugin validate` は `--strict` を付けない（`version` を書かないので必ず失敗する）。終了コード 0 で、警告が `version` が無いことだけならよい
- plugin.json に `version` を書かないのは、コミットの SHA を版にして、マージのたびに自動で届くようにするため。書くと、版を上げない限り、自動更新でも `claude plugin update` でも更新が届かなくなる
- `claude -p --settings <ファイル>` で試すときは、`enabledPlugins` を含む設定を渡さない（そのプラグインが user スコープに自動で入る）
