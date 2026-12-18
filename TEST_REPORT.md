# 江戸—明治 浮世絵・絵双六 (E-Sugoroku V2.1) — 実測テスト・検証レポート

実行日時: `2026-12-18`  
対象ブランチ: `main`（ベースコミット `5f91e1d`＋第2回監査対応パッチ）  
対象仕様書:
- [`docs/EDO_MEIJI_ESUGOROKU_GAMEPLAY_REDESIGN.md`](docs/EDO_MEIJI_ESUGOROKU_GAMEPLAY_REDESIGN.md)（江戸—明治期 絵双六玩法再設計仕様書）
- [`docs/GAME_DESIGN_SPEC_V1.1-V2.0.md`](docs/GAME_DESIGN_SPEC_V1.1-V2.0.md)（V1.1〜V2.0 設計仕様書）

> 注記: `tools/verify_all.py --json-out <file>` は実行時の `gitBranch`・`gitCommit` および各スイートの実測チェック数を JSON に自動出力します。CI（`.github/workflows/ci.yml`）は `main` への push / PR ごとに全非ブラウザ検証スイートと `npm audit` を自動実行します。

---

## 1. 総合検証サマリ

| 検証スイート | 実行コマンド | 結果 | チェック数 |
|---|---|---|---:|
| 1. ファイル構成・四巻独立性監査 | `python3 tools/verify_all.py` (layout) | **PASS** | **32 / 32** |
| 2. JavaScript / ESM 構文検証 | `node --check`（`mobile/js/*`, `server/*`, `server.js`, `tools/` 全24モジュール） | **PASS** | **24 / 24** |
| 3. C11 レガシープロトタイプ検証 | `gcc -std=c11 -O2 -Wall -Wextra -Werror` + `test_rules` | **PASS** | **92 / 92** |
| 4. JS 規則単体・到達性・1,000局シミュレーション | `node tools/test_js_rules.mjs` | **PASS** | **73 / 73** |
| 5. バックエンド API・認証・セキュリティ検証 | `node --test server/server.test.mjs` | **PASS** | **16 / 16** |
| 6. 依存関係脆弱性監査 | `npm audit --audit-level=high` | **PASS** | **0 vulnerabilities** |
| 7. GitHub Pages 静的バンドル検証 | `npm run build:pages` | **PASS** | **8 / 8 artifacts** |
| 8. デプロイスクリプト構文検証 | `bash -n deploy-vps.sh` | **PASS** | **0 errors** |
| **合計（自動検証）** | `python3 tools/verify_all.py` + `npm test` | **ALL PASS** | **237 checks** |

※ ヘッドレス Chromium E2E スイート（`python3 tools/verify_all.py --browser --port 8090`）は WebGL 描画対応の Chromium 環境で実行し、`--json-out` に記録される実測値を正本とします（本パッチにて `server/app.mjs` の `Cache-Control` 順序および `.js` / `manifest.json` の MIME Type 不整合を修正済み）。

---

## 2. 江戸—明治 絵双六再設計 (V2.0–V2.1) 検証項目

### 2.1 三種の歴史移動エンジン (`movementMode`) と単発落格指示 (`landingInstruction`)
- **`mawari`（廻り双六 / 巻ノ壱 東海道五十三次道中双六）**:
  - 25格「道中略式」と **55格「東海道五十三次完本（日本橋＋53宿場＋京都三条大橋）」** の即時切替を検証。
  - 落格指示（`rest`・`returnTo`・`moveTo`）が 1 ターン最大 1 回のみ実行され、上り丁度止まり（`exact-bounce`）＋ 3 連続折り返し救済（`pity_goal`）が機能することを確認。
- **`tobi`（飛び双六 / 巻ノ弐 百種怪談妖物双六）**:
  - 全格の `dieDestinations: { 1..6: targetNodeId | null }`、無目的地停留（`tobi_stay`）、および 3 連続停留時の透明な救済（`pity_guide`）を検証。
- **`tobi-mawari`（飛び廻り双六 / 巻ノ参 英勇揃伊呂波双六・巻ノ肆 源氏物語五十四帖）**:
  - 巻ノ参 `full48`（いろは47文字＋京大上り）および巻ノ肆 `full54`（桐壺〜夢浮橋＋関屋 `#15` 分岐）の全ノード到達性 100% を検証。

### 2.2 複数駒の同格共存・2〜4人対局・特別盤『しん工夫けん双六』
- 2〜4人手番ローテーション、同格平和共存（`allowSharedSquare: true`）、および `ruleMode: 'kitsune'`（順逆移動＋狐拳＋菓子点棒）を検証。

### 2.3 有向グラフ到達性検証と 1,000局自動シミュレーション
- `EsugorokuCore.verifyBoardReachability`: 全四巻および完本切替盤面でデッドエンド `0` 件・無限ループ `0` 件を確認。
- `EsugorokuCore.runHistoricalSimulation`: 四巻 × 各250局 ＝ **計1,000局**で **完走率 100% (`1000 / 1000`)** を確認。

### 2.4 バックエンド認証・クラウドセーブ・セキュリティ強化
- `scrypt` パスワードハッシュ＋タイミング対策ダミー検証、SHA-256 ハッシュ化 256-bit セッショントークン（`HttpOnly`, `SameSite=Lax`, HTTPS 時 `Secure`＋HSTS）、ユーザー間セーブ完全分離、同一オリジン（CSRF）防御、認証・セーブ双方のレート制限、本番 `DATABASE_URL` 未設定時の起動ガード（`R-2`）を自動テストで確認。
