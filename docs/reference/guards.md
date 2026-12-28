# ガードと設定の仕組み・限界

[README](../../README.md) の「入ったかを確かめる」と「中身」から移した、ガードと設定の仕組みと限界。

## 記録の `permissionDecision` の見方

- 「入ったかを確かめる」の 2 の1つ目（`git fetch origin`）は settings.json の allow が効いている印で、記録（`<ホーム>/.claude/projects/<プロジェクト>/<セッション>.jsonl`）の、そのツールの結果の `permissionDecision` が `"source":"config"` になる。
- 「入ったかを確かめる」の 2 の2つ目（ラッパーの `-Mode check`）では、記録の `permissionDecision` は `"source":"hook","reasonType":"hook"` になる（Claude Code 2.1.312 で確かめた）

## `guard-bash.mjs` が本物とみなすもの

`guard-bash.mjs` の本物とは、プラグインのキャッシュ（フック自身の根）かマーケットプレイスの写しの `skills/codex/scripts/` にあるもので、リンクをたどった実体で比べる。前に `cd <パス> && ` が付いてもよい。`node` とパスの間に何か入る形・引数に `;`・`&&`・`$(…)` などがつく形・偽物は、何も返さずに今の決まりに任せる

## ガードが設定を読む根

ガードが設定を読む根は、プロジェクトの根・そのメインのチェックアウトの根・編集先が入っている git の根（`.claude/worktrees/<名前>/` の中など。そのメインの根も）・フックの cwd の git の根（メインの根が同じときだけ）で、根ごとに `.claude/ai-team.json`、無ければ `repo-files/claude/ai-team.json`（テンプレートのリポジトリ）を読む。`secretPatterns` は全部を合わせ、プロジェクトの根からの相対パスと、そのパターンを書いた設定の根からの相対パス（入れ子のリポジトリ用）の両方に当てる。`.git`（プロジェクトや編集先から上へたどって見つかる祖先のフォルダのものも含む）を読めないときも止める。

## 秘密情報の読み取りの限界

- settings.json の `Read(...)` の deny は、Claude Code が見分けるファイルのコマンド（`cat`・`head`・`tail`・`sed`・`tee`）とリダイレクトの先にも効く。効かないのは、ファイル名を書かない読み方（`grep -r`）・スクリプト（node・python）・`git diff`・`git log -p`
- `git show` は、秘密情報の名前（`wp-config.php`・`.env*`・`.dev.vars`・`.kv/`）を含む形だけ deny で止める。名前を引用で割る形（`'wp-con'fig.php`）や、ハッシュで指す形（`git show <ハッシュ>`）はすり抜ける。前置きがつく形（`git -C . show …`・`git --no-pager show …`）も決まりに当たらないが、組み込みの許可にも当たらないので、Manual では確認、auto では判定器に回る（Claude Code 2.1.312 で確かめた）。名前は部分一致なので、`.env` を名前に含むほかのファイル（`app.environment.json` など）や、秘密情報を除く指定（`':(exclude)**/.env*'`）を書いた `git show` も止まる
- `--output`（`git diff`・`git log`・`git show` がファイルへ書く）は、`--output` を含む形だけ deny で止める。引用で割る形（`--out'put'`）や、前置きがつく形（`git --no-pager diff --output`）は、決まりに当たらない。前置きつきは今は確認に回る（default で reject）が、決まりで止めているわけではない
- 健さんのラッパーの偽物（リポジトリの中に置いた同じ名前のスクリプト）は、フックの allow に当たらないので、Manual では確認が出る。auto では判定器に回り、判定器が通せば動く（Claude Code 2.1.312 で、判定器が通した例を確かめた）。決まりで止めているわけではない
