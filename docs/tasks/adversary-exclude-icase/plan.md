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
- `secretPatterns` のグロブ（`globToRegExp`）は、git の `glob` の pathspec と意味が違う（最初の版は「そのまま渡せる」と書いていて誤り。藤さんと健さんの指摘で分かった）
  - `**/` と最後の `/**` 以外の `**`（`**.pem`・`a/**b` など）：ガードは `/` をまたいで当て、git は `*` と同じに扱う
  - 最後の `/**`：ガードはそのもの自身にも当て、git は当てない
  - `?`：ガードはコードポイント1つに当て、git は ASCII 以外の1文字に当てない
- git の `icase` がそろえるのは ASCII の英字だけ。ガードの `toLowerCase()` は ASCII 以外もそろえる
- 藤さんの定義は、`secretPatterns` を読む場所を書いていなかった。ガードと健さんのラッパーは、作業の根とメインのチェックアウトの根の両方を読む（`skills/codex/SKILL.md`）
- `origin/main` を `glob,exclude` で grep した範囲では、秘密情報を外して差分を取る書き方は、この1か所だけ

## やること

### 1. `plugins/ai-team/agents/adversary.md`（21行目）

- 除外の例の4つを `(glob,icase,exclude)` にする
- `icase` を付ける理由を、`glob` の理由の隣に1つ書く。そろえるのは ASCII の英字だけ、とも書く
- `secretPatterns` の話は、下の箇条1つに分ける
  - 読む場所は、健さんのスキルと同じ言い方で書く（作業の根とメインのチェックアウトの根）
  - **pathspec に写さない。** 先に名前だけを出し、当たる名前を `':(exclude,literal)<名前>'` で1つずつ外す。当て方は、定義に書き写さず、ガードの `globToRegExp` と `forMatch` を指す
  - ここまでの経緯：「同じ形で足す」（最初の版）→「一部の `**` は2つに開く」（藤さんの指摘の後）→「一部の `**` だけ名前を先に出す」（健さんの1巡目の後）と、写し方の例外を足してきた。健さんの2巡目で、最後の `/**` と `?` でも意味が違うと分かったので、写すこと自体をやめた

## やらないこと

- 編集のガードと健さんのラッパーの照らし方の変更
- README の直し（除外の書き方には触れていないため）
- テストの追加（エージェントの定義の文で、打つチェックコマンドが無いため）

## 確かめ

上の仮のリポジトリで打った結果（2026-12-03）：

- 定義から取り出した例のとおりに `git diff <比べる先>...HEAD --name-only` を打つと、`normal.txt` だけが残る
- 作業ツリーで `.ENV` を書き換え、未追跡の `sub/.Env.New` を作って、`git diff HEAD --name-only` と `git status --porcelain -uall` に同じ除外を付けると、どちらも何も出ない（`git status` は、除外を付けなければ2つとも出る）
- `top.pem`・`deep/dir/Key.PEM`・`secretsX.txt`・`secretsdir/in/f.txt`・`a/zb`・`a/x/y/qb` を足して、`**.pem`・`secrets**`・`a/**b` を確かめた（`git ls-files` で）
  - そのまま渡すと、`deep/dir/Key.PEM` と `a/x/y/qb` が残る
- `private/key.secret`・`xy`・`xfoo/y` を足して、名前を先に出す形を確かめた
  - `git diff --name-only` で名前を出し、`':(exclude,literal)private/key.secret'` のように1つずつ付けると、3つとも外れる。既定の例（`(glob,icase,exclude)`）と一緒に付けても効く
  - 未追跡の `private/new.secret` も、`git status --porcelain -uall` に同じ形を付けると出ない
- `É.txt` は、`':(glob,icase,exclude)**/é.txt'` では外れない
- ファイル `privfile` は `':(glob,icase,exclude)privfile/**'` では外れない。`p/鍵.json` は `':(glob,icase,exclude)p/?.json'` では外れない
- `.md` だけの直しなので、README の「このリポジトリで打つチェックコマンド」に当たるものは無い

分かっている限界：

- 既定の4つの名前で、ASCII 以外の英字の大文字小文字が違うことは無いが、`icase` がそろえるのは ASCII だけ（定義に書いた）
- 名前を先に出す形は、当たるかどうかを藤さんが目で判定する。迷ったら当たる側に倒す、と定義に書いた

## 完了条件

- `adversary.md` に書いた例のとおりに打つと、名前の大文字小文字が違う秘密情報のファイルが、差分から外れる
