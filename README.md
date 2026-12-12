# 回転リバーシ

Rotation Reversi

## ファイル構成

| ファイル | 役割 |
| --- | --- |
| `index.html` | ホーム・対局・結果のHTML |
| `assets/css/game.css` | 盤面・メニュー・演出の固有スタイル |
| `assets/css/utilities.css` | ローカルに生成済みのTailwind CSS |
| `assets/js/game.js` | ゲーム進行、盤面描画、画面操作、音声、タブ間対戦 |
| `assets/js/i18n.js` | 15言語の表示文と選択状態 |
| `assets/workers/cpu.js` | CPUの探索処理。失敗時はゲーム本体へ戻る |
| `tools/tailwind.input.css` | ユーティリティCSSの生成元 |

### ローカルで確認する

リポジトリ直下で `python3 -m http.server 8000` を実行し、ブラウザで `http://localhost:8000/` を開きます。
HTMLの直開きではなくローカルサーバーを使ってください。JavaScriptモジュールとCPU Workerを同じ配信元から読み込むためです。

既存のスタイルだけを編集する場合はビルド不要です。HTMLやJSに新しいTailwindクラスを追加したときは、次を実行して生成済みCSSもコミットします。

```sh
npm ci
npm run build:css
```

遊ぶ端末にNode.jsは不要です。配布ファイルは[Pagesのワークフロー](.github/workflows/pages.yml)が用意します。

同一ブラウザの別タブ対戦はブラウザ内通信です。別端末間のオンライン対戦は、設定済みのCloudflare Workerを使います。ローカルの自動検査は `npm run test:online`（本番接続なし）。通信方式や公開時の注意は[オンライン対戦の資料](worker/README.md)を参照してください。
