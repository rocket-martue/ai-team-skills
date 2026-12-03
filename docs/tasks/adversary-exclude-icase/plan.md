# 計画：藤さんの差分を、ガードと同じ判定で秘密情報を外して出す（#119）

- 作成：2026-12-03 ガネーシャ（同じ日に、設計を変えて書き直した。経緯は下）
- ブランチ：`fix/119-adversary-exclude-icase`（worktree：`C:\Temp\wt\ai-team-skills-119`。`origin/main` から）
- 計画書：`docs/tasks/adversary-exclude-icase/plan.md`（同じ PR に入れる）
- イシュー：#119（**Closes**。マージの後に残る確かめは無い）
- 実装・確かめ・コミット・PR：ガネーシャ
- レビュー：設計を変えたので、健さんの `review` を1巡目から数え直す（上限3巡。3巡目でも2件出たので、まーちゅうと相談して、4巡目・5巡目・6巡目と、直してもう1巡ずつ回した）。藤さんは前の設計で1回回したので、もう回さない

## Context

`plugins/ai-team/agents/adversary.md` の21行目は、藤さんが差分を打つときに秘密情報のパスを外す例を、`':(glob,exclude)**/.env*'` の形の pathspec で書き、「と、`.claude/ai-team.json` の `secretPatterns`」と続けている。穴が2つある。

1. git の `glob` の pathspec は、`core.ignorecase` が `true` の Windows でも大文字小文字を区別する。`.ENV`・`WP-CONFIG.PHP` が除外から漏れる（#119 の起点）
2. `secretPatterns` のグロブは、ガード（`hooks/ai-team-config.mjs` の `globToRegExp`）と git の pathspec で意味が違うので、pathspec に写せない

### ここまでの経緯（2026-12-03）

文で直そうとして、藤さん1回・健さん3巡のどれでも新しい穴が出た。

- 「`secretPatterns` も同じ形で足す」→ `**.pem`・`a/**b` は、ガードは `/` をまたぎ、git は `*` と同じに扱う
- 「一部の `**` は2つに開く」→ `**` が複数あると組み合わせが足りない
- 「一部の `**` だけ、名前を先に出して1つずつ外す」→ 最後の `/**`（ガードはそのもの自身にも当てる）と `?`（ガードはコードポイント1つ、git は ASCII 以外に当てない）でも意味が違う
- 「全部、名前を先に出して藤さんが目で当てる」→ `--name-only` は名前を変えた元を出さない（`--no-renames` が要る）・ASCII 以外の名前は引用されて出る（`-z` が要る）

写し方の決まりを足すたびに穴が出るので、まーちゅうと相談して、**藤さんが手で写す・目で当てるのをやめ、ガードの判定の正本（共有モジュール）をそのまま使うスクリプトに差分を出させる**ことにした（2026-12-03）。

### 調べて分かったこと

- 共有モジュール `hooks/ai-team-config.mjs` は、`isSecretPath`（既定の4つ＋足したグロブ。`forMatch` でそろえる）・`readConfig`・`CONFIG_CANDIDATES`・`gitRoots`（作業の根とメインのチェックアウトの根）・`toSlash` を export している
- 健さんのラッパー（`skills/codex/scripts/invoke-codex.mjs` の754〜781行）は、名前を `git status --porcelain -z -uall --ignore-submodules=none` と `git diff --name-only --no-renames -z --ignore-submodules=none <基準>...HEAD --` で集め、作業の根とメインの根の両方の設定で照らす。`R`・`C` の項目は、次の項目の元の名前も拾う
- 共有モジュールの CLI（`check`）は、入力も出力もファイルなので、ファイルを作らない藤さんからは使えない
- `git diff`・`git status` に `--pathspec-from-file` は無い（git 2.56.1 で確かめた）。名前をシェルで渡すと、引用・`xargs` の分割・空の入力のときの動きで、また穴ができる。**git はスクリプトの中から、引数の配列で起こす**
- `':(exclude,literal)<名前>'` は、名前どおりに1つだけ外す（前の設計のときに仮のリポジトリで確かめた）
- 藤さんの Bash で `node …` を打つと、`repo-files/claude/settings.json` の allow（`git diff:*` など）にも、`guard-bash.mjs` の allow（健さんのラッパーだけ）にも当たらないので、Manual では確認が1回出る

## やること

### 1. `plugins/ai-team/scripts/adversary-diff.mjs`（新規）

呼び方：`node "${CLAUDE_PLUGIN_ROOT}/scripts/adversary-diff.mjs" [-C <作業の根>] <比べるブランチ>`

1. `<比べるブランチ>` が無い・`-` で始まる・知らない引数 → 止める（終了コード 1）
2. `git rev-parse --show-toplevel` で作業の根を取る。共有モジュールの `gitRoots` でメインのチェックアウトの根も取る（`broken` なら止める）
3. 両方の根で `readConfig`。壊れていれば、何も出さずに止める（終了コード 2）
4. 名前を集める（ラッパーと同じ打ち方）：`git diff --name-only --no-renames -z --ignore-submodules=none <比べるブランチ>...HEAD --` と `git status --porcelain -z -uall --ignore-submodules=none`（`R`・`C` は元の名前も）
   - そのまま扱えない名前があれば、何も出さずに止める（終了コード 1）。UTF-8 として正しくないバイト（健さんの1巡目。置き換えの字になり、外す指定が元の名前に合わない）と、制御文字（健さんの2巡目。改行で一覧が割れる）。名前を引用して出す決まりは足さず、止める側に1つにまとめた
   - 名前の頭の U+FEFF は、BOM として落とさない（健さんの2巡目）
5. `isSecretPath` に当たる名前と、リンクを通る名前を「外すパス」にする
   - リンクを通る名前：リンクをたどった実体が、作業の根の実体の下の同じ名前でないもの。そのもの自身がリンクのときも、途中のフォルダがリンク（Windows のジャンクションなど）のときも、これ1つで見る。見た目の名前が当たらなくても、先が秘密情報のことがあるため
   - 追跡済みでも未追跡でも同じに見る（健さんの3〜5巡目。3巡目は未追跡のリンクそのもの、4巡目は未追跡の途中のフォルダ、5巡目は追跡済みのフォルダの差し替え。未追跡の一覧だけに当てていた判定を、ここ1か所にまとめた）
   - git には、pathspec の読み方を変える環境変数（`GIT_LITERAL_PATHSPECS` など4つ）を渡さない（健さんの5巡目。あると、外す指定がただの名前として読まれ、全部の差分が出る）
6. 次を、この順で標準出力に出す。git は `spawnSync` に引数の配列で渡す（シェルを通さない）
   - 外したパスの名前（中身は出さない）
   - `git diff --no-ext-diff --no-textconv --no-color <比べるブランチ>...HEAD -- . ':(exclude,literal)<名前>'…`
   - `git diff --no-ext-diff --no-textconv --no-color HEAD -- . ':(exclude,literal)<名前>'…`（未コミット。ステージ済みも入る）
   - 未追跡のファイルの名前（外すパスを除く。藤さんが Read で読む）
   - 2つの `git diff` には `--submodule=short` も付ける（健さんの3巡目。`diff.submodule=diff` の設定があると、サブモジュールの中の差分まで出るため。ラッパーと同じ）
7. git が失敗した（引数が長すぎて起こせないときも）ら、止める（終了コード 1）。途中まで出した差分があっても、秘密情報を外した後のものだけ

終了コード：0 = 出せた / 1 = 引数・git の失敗 / 2 = 設定ファイルが壊れている

### 2. `plugins/ai-team/scripts/test-adversary-diff.mjs`（新規。依存なし。ほかの `test-*.mjs` と同じ形）

仮のリポジトリを作って、スクリプトの出力に、秘密の印が出ない・ふつうのファイルの印は出る、を見る。

- 既定の4つ：大文字小文字の違う名前（`.ENV`・`sub/WP-CONFIG.PHP`。Windows・Mac だけ）
- `secretPatterns`：`private/**`（中のファイル・ASCII 以外の名前 `private/鍵.json`）・`solo/**`（ファイル `solo` 自身）・`p/?.json`（`p/鍵.json`）・`**.pem`（`deep/dir/key.pem`）
- 名前を変えた元：`private/token.json` → `examples/token.json`（消えた行の秘密の値が出ない）
- 未コミット：書き換えた秘密情報・未追跡の秘密情報（名前は「外したパス」にだけ出る）・未追跡のふつうのファイル（未追跡の一覧に出る）
- worktree：設定がメインのチェックアウトの根にだけあっても外れる
- 設定ファイルが壊れている → 終了コード 2 で、差分は出ない
- 比べるブランチが `-` で始まる・無い → 終了コード 1
- UTF-8 として正しくない名前（Linux だけ）・改行を含む名前（Mac・Linux だけ）→ 終了コード 1
- 追跡済みのフォルダを、秘密情報のフォルダへのリンクに差し替える → 先の中身が出ない
- `GIT_LITERAL_PATHSPECS=1` → 同じ出力
- 名前の頭が U+FEFF → 外れる
- 未追跡のリンク → 未追跡の一覧に出ない（リンクを作れない環境では飛ばす）
- リンクのフォルダ（Windows ではジャンクション）を通る未追跡のファイル → 未追跡の一覧に出ない
- `diff.submodule=diff` の設定があるサブモジュール → 中の差分が出ない

### 3. `plugins/ai-team/agents/adversary.md`（21〜22行目）

- 差分は、上のスクリプトで出して読む、に書き換える。pathspec の例と、`secretPatterns` の箇条（前の設計）は消す
- スクリプトを打てない・0 以外で終わったときは、自分で `git diff` を打たずに、そう報告する
- 「外した」と出たパスは、ほかのコマンド（`git diff`・`git log -p`・`git show`）でも開かない

### 4. `README.md`

- 「中身」の表に `scripts/adversary-diff.mjs` の行を足す。確かめのスクリプトの行に `scripts/test-adversary-diff.mjs` を足す
- 「このリポジトリで打つチェックコマンド」の表に行を足す（`plugins/ai-team/scripts/`・`hooks/ai-team-config.mjs` → `node plugins/ai-team/scripts/test-adversary-diff.mjs`）

## やらないこと

- 編集のガードと健さんのラッパーの照らし方の変更。共有モジュールの変更（export 済みのものだけを使う）
- `guard-bash.mjs` の allow に、このスクリプトを足すこと（Manual では、藤さんを呼ぶたびに確認が1回出る。足すかは別のイシューで決める。秘密情報に関わるフックなので、この PR に混ぜない）
- gh-skills の頼みの文（プラグインが無いセッション用）の直し。そちらは pathspec の例（`icase` 付き）のまま

## 分かっている限界

- 藤さんが自分で打つ `git log -p`・`git show <ハッシュ>` は、このスクリプトを通らない（定義の「しないこと」と、「外したパスは開かない」の文で縛るだけ）
- サブモジュールの中の変更は、名前を集める対象に入らない（差分にも中身は出ない。短い形の1行だけ）
- Linux では `forMatch` が大文字小文字をそろえないので、`.ENV` は外れない（ガードと同じ。別のファイルなので）

## 確かめ

- `node plugins/ai-team/scripts/test-adversary-diff.mjs`。Windows（この PC）と、Linux（Docker の `node:22-bookworm`。プラグインのフォルダを読むだけで渡す）の両方で回す。Windows で作れない形（シンボリックリンク・改行を含む名前・UTF-8 として正しくない名前）は Linux で通す。Mac では回していない
- 共有モジュールは変えないが、import するので `node plugins/ai-team/hooks/test-guard-code-edit.mjs` も打つ
- この worktree でスクリプトを実際に打って、出力の形を見る

## 完了条件

- `adversary.md` に書いたとおりに打つと、名前の大文字小文字が違う秘密情報のファイル（Windows・Mac）と、`secretPatterns` に当たるファイル（上の確かめの形）が、差分に出ない
- `node plugins/ai-team/scripts/test-adversary-diff.mjs` が全部通る
