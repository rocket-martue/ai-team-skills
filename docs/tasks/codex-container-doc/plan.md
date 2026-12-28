# codex の SKILL.md のコンテナの節を、別のファイルに分ける（#134）

- リポジトリ：rocket-martue/ai-team-skills（このリポジトリだけ）
- ブランチ：`docs/134-codex-container-doc`（worktree `C:\Temp\wt\ai-team-skills-134`）
- イシュー：#134。PR には `Closes #134`
- 改訂履歴：
  - 2026-12-28 初版
  - 2026-12-28 藤さん（計画・1周目。必須なし・推奨5）の指摘で改訂。`-Container` の説明を `review` と `check` の両方に効く独立した項目にする。55行目にも `container.md` を足す。完了条件を直し、README を入れる。字数を直す（前の数はバイトだった）。「同じフォルダ」で届くことを記録で確かめた

## 目的

`-Container` を付けない健さんの呼び出しで、コンテナの節を読まずに済むようにする。付ける呼び出しでは、必要な手順が今と同じに全部読める。

## 確かめたこと

- `-Container` の使われ方：この PC の会話の記録では、2026-10-30（機能を作った日の確認と #109 の作業）の後に打った記録が見つからない。`.claude/ai-team.json` に `container` を書いたリポジトリも、`C:\GitHub`・`C:\local-site` の直下には無い。ほかの PC・配った先は見ていない
- 節の大きさ：SKILL.md 5,913字のうち約1,160字（約2割）。イシューの「半分近く」より小さい
- SKILL.md の中で節の名前を指しているのは37行目（「下の『コンテナの中のレビュー』」）だけ。`-Container` を勧める行は55行目にもある。スクリプトが止める文は、どれも README を指していて、SKILL.md の節は指していない
- `mejed.md:35` は SKILL.md を Read で読む。メジェドが頼めるのは `consult`・`image` だけで、`-Container`（`review`・`check`）は使わない

## 決めたこと

- 機能は残し、文書だけ分ける（まーちゅう 2026-12-28。使っている人がいないと言い切れないため）
- 分けた先は `plugins/ai-team/skills/codex/container.md`（`container/` のフォルダは Docker のイメージの材料なので、中には入れない）
- 指し方は「この SKILL.md と同じフォルダの `container.md`」。Read で開いた SKILL.md では `${CLAUDE_PLUGIN_ROOT}` が展開されず、マーケットプレイスの写しから読むこともあるため。Skill ツールで読んだときは、頭に `Base directory for this skill: <スキルのフォルダ>` が出る（会話の記録で確かめた）ので、場所は分かる

## 触るファイル

- `plugins/ai-team/skills/codex/container.md`（新規）：SKILL.md 62〜80行目の節を、文を変えずに移す。見出しを `# コンテナの中のレビュー（`-Container`）` にし、頭に「SKILL.md の続き。`-Container` を付けるときだけ読む」の1行を足す
- `plugins/ai-team/skills/codex/SKILL.md`
  - 62〜80行目の節を消す
  - 37行目を次に変える（`review` だけでなく `check` で来た人にも当たるように、`-Container` の項目にする）：「`-Container`（`review`・`check` に付けられる）：健さんにテストも打たせたいとき。**付ける前に、この SKILL.md と同じフォルダの `container.md` を Read で読む**（前提・止まる条件・新しい PC での始め方・後始末）。付けない `review` は、この PC の read-only の sandbox で読むだけ（テストは打たない）」
  - 55行目の「走らせたいときは `-Container`」を「走らせたいときは `-Container`。先に `container.md` を読む」に変える
- `README.md:283`（中身の表の `skills/codex/` の行）：`container.md` は `-Container` を付けるときだけ読む手順、と足す

## やらないこと

- ラッパー・テスト・Dockerfile・`container` の設定を変えること
- コンテナ以外の節を削ること
- README の「コンテナでのレビュー」を直すこと（#133）
- 機能を外すこと

## 確かめ方

- 移した節の本文が、元の SKILL.md の節と1字も違わない（`git show origin/main:…` から切り出して `diff`）
- `git grep` で `container.md` を探し、当たる行の指す先（ファイル）がある。SKILL.md に「下の『コンテナの中のレビュー』」が残っていない
- `node plugins/ai-team/skills/codex/scripts/test-invoke-codex.mjs`：ラッパーは変えないが、スキルのフォルダにファイルが増えるので1回打つ
- `claude plugin validate .` と `claude plugin validate plugins/ai-team`
- 差分は健さんの `review` を1回

## 完了条件

- SKILL.md に、コンテナの前提・止まる条件・後始末の節が無い
- SKILL.md の `-Container` の項目と、「ラッパーがしてくれること」の `-Container` に触れる行の両方に、`container.md` を先に読むことが書いてある
- 元の節の見出しを除いた本文が、1字も違わずに `container.md` にある
- README の中身の表の `skills/codex/` の行に、`container.md` が書いてある
