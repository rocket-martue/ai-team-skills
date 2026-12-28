# コンテナの中のレビュー（`-Container`）

SKILL.md の続き。`-Container` を付けるときだけ読む。

`review`（と `check`）に `-Container` を付けると、Docker のコンテナの中で健さんを動かし、`.claude/ai-team.json` の `container.test` のテストも打たせる（コンテナの中だけ `workspace-write`）。流れと理由は、このプラグインのリポジトリの `docs/tasks/archive/codex-container/plan.md`。

- 前提（どれかが欠けていれば、理由と直し方を出して止まる。黙って今の `review` に戻らない）
  - リポジトリの `.claude/ai-team.json` に `container`（`setup`：準備のコマンド、`test`：テストのコマンド）がある
  - Docker が動いていて、向き先がこの PC（`DOCKER_CONTEXT` が無い。`DOCKER_HOST` は `unix://`・`npipe:////./pipe/…` だけ）
  - コンテナ用のログインがある（PC ごとに1回。README の「コンテナでのレビュー」）
  - 各 PC の AGENTS.md に、コンテナのレビューの節（`<!-- ai-team: container-review v1 -->` の行で始まる節）がある
- 秘密情報のファイル（`.env.example` のような例のファイルも）は、変更していなければ写さないだけ（名前も健さんに送らない）
- 次のどれかがあると止まる。どのファイルかは止める文に出る（健さんには送らない）
  - 変更（ステージ・書き換え・無視されていない未追跡・`-Base` の差分）に入っている秘密情報のファイル
  - サブモジュール・未追跡の入れ子のリポジトリ
  - リポジトリの根より下のリンク（シンボリックリンク・ジャンクション）・綴りの大文字小文字が索引とディスクで違うファイル
  - 名前に改行などの制御文字を含むファイル
- 写すのは、今ディスクにあるファイル（追跡しているものと、無視されていない未追跡のもの）と差分だけ。git の履歴は写さない。この PC のリポジトリには何も書かない
- 新しい PC では、先に `-Mode check -Container` を打つ（イメージを作り、ログインが無ければログインのコマンドを出す）
- 強制終了すると、コンテナ・作業用のボリューム・一時ディレクトリが残ることがある。消し方は、マーケットプレイスの写し（`~/.claude/plugins/marketplaces/ai-team-skills/`）の `docs/reference/container-review.md`
- devcontainer の中では、Docker が使えなければ止まる
