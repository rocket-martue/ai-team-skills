# 計画：藤さんの差分の取り方で、秘密情報の除外に `icase` を付ける（#119）

- 作成：2026-12-03 ガネーシャ
- ブランチ：`fix/119-adversary-exclude-icase`（worktree：`C:\Temp\wt\ai-team-skills-119`。`origin/main` から）
- 計画書：`docs/tasks/adversary-exclude-icase/plan.md`（同じ PR に入れる）
- イシュー：#119（**Closes**。マージの後に残る確かめは無い）
- 実装・確かめ・コミット・PR：ガネーシャ（1行の直しなので、メジェドには頼まない）
- レビュー：PR の前に藤さんを1回、その後に健さんの `review`（まーちゅうの選択。2026-12-03）
- このセッションにはプラグイン ai-team が入っていないので、藤さんは、gh-pr の頼みの文を渡した汎用のサブエージェント（Fable）

## Context

`plugins/ai-team/agents/adversary.md` の21行目は、藤さんが差分を打つときに秘密情報のパスを外す例を、`':(glob,exclude)**/.env*'` の形で書いている。

git の `glob` の pathspec は、`core.ignorecase` が `true` の Windows でも、大文字小文字を区別する。`.ENV`・`WP-CONFIG.PHP` のように大文字小文字の違う名前のファイルに変更があると、除外から漏れて、藤さんが打つ差分に中身が出る。

調べて分かったこと（2026-12-03）：

- 仮の git リポジトリ（Windows・`core.ignorecase = true`・git 2.56.1）で、`.ENV`・`.Dev.Vars`・`.KV/x`・`sub/WP-CONFIG.PHP`・`Log/a.txt`・`.env.local`・`normal.txt` を変えて確かめた
  - 今の例（`(glob,exclude)`）と `':(glob,exclude)log/**'` では、`.env.local` だけが外れ、ほかの大文字小文字の違う名前は差分に残る
  - `(glob,icase,exclude)` にすると、`normal.txt` だけが残る
- 編集のガード（`plugins/ai-team/hooks/ai-team-config.mjs` の `forMatch`）は、Windows と Mac ではパスとグロブを小文字にそろえてから照らす。Linux ではそろえない
  - `icase` をいつも付けると、Linux ではガードより広く外すことになる。外しすぎる側なので、そのままにする
- `secretPatterns` のグロブ（`globToRegExp`）は、根から当てる形で、`**/`・`/**`・`*`・`?` だけを使う。git の `glob` の pathspec にそのまま渡せる
- `origin/main` を `glob,exclude` で grep した範囲では、秘密情報を外して差分を取る書き方は、この1か所だけ

## やること

### 1. `plugins/ai-team/agents/adversary.md`（21行目）

- 除外の例の4つを `(glob,icase,exclude)` にする
- `secretPatterns` も、同じ形 `':(glob,icase,exclude)<パターン>'` で足すと書く
- `icase` を付ける理由を、`glob` の理由の隣に1つ書く

## やらないこと

- 編集のガードと健さんのラッパーの照らし方の変更
- README の直し（除外の書き方には触れていないため）
- テストの追加（エージェントの定義の文で、打つチェックコマンドが無いため）

## 確かめ

- 上の仮のリポジトリで、直した後の例のとおりに `git diff <比べる先>...HEAD`・`git diff HEAD`・`git status --porcelain -uall` を打ち、大文字小文字の違う名前の秘密情報のファイルが出ないこと
- `.md` だけの直しなので、README の「このリポジトリで打つチェックコマンド」に当たるものは無い

## 完了条件

- `adversary.md` に書いた例のとおりに打つと、名前の大文字小文字が違う秘密情報のファイルが、差分から外れる
