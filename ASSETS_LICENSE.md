# 素材・史料典拠・ライセンス一覧 (Assets, Historical References & Licensing)

本プロジェクトのソースコードは [`LICENSE`](LICENSE)（MIT License）の下で公開されています。  
ゲーム内の画像・フォント・史料考証データの出典およびライセンス条件は以下の通りです。

---

## 1. ソースコード

- **対象**: `server.js`, `server/`, `mobile/js/`, `mobile/styles.css`, `mobile/index.html`, `core/`, `tools/`
- **ライセンス**: MIT License（[`LICENSE`](LICENSE) を参照）
- **ランタイム依存パッケージ**: `express` (MIT), `compression` (MIT), `pg` (MIT), `three` (MIT)

---

## 2. 館蔵史料（ルール設計・盤面構成の学術典拠）

以下の博物館・大学アーカイブ所蔵の江戸—明治期絵双六は、**移動形式（廻り・飛び・飛び廻り）・マス構成・落格指示・狐拳規則の設計典拠**として参照しています。各盤面ノードは `sourceNote: 'museum-verified' | 'historical-adaptation'` により、史料確認事項とデジタル翻案を明示区別しています。

| 巻 / モード | 参照史料 | 所蔵・アーカイブ | 備考 |
|---|---|---|---|
| 巻ノ壱（東海道） | 《東海道五十三駅道中記細見雙六》 | 三重県総合博物館 | 廻り双六構成・川止め・箱根手形・四日市飛びの典拠 |
| 巻ノ弐（百種怪談） | 《百種怪談妖物双六》（E120200301） | 東京学芸大学教育コンテンツアーカイブ | 飛び双六・百物語振出〜古御所の妖猫上りの典拠 |
| 巻ノ参（英勇揃） | 《英勇揃伊呂波双六》 | 国立国会図書館デジタルコレクション | 飛び廻り・いろは仮名引きの典拠 |
| 巻ノ肆（源氏物語） | 源氏物語五十四帖絵双六 | 国文学研究資料館 | 帖順構成・関屋分岐の典拠 |
| 特別盤（狐拳） | 安政4年（1857）歌川国郷『しん工夫けん双六』 | 江戸期版画史料 | 順逆移動・狐拳・菓子点棒の典拠 |

> **重要（画像再利用について）**: 今後、各館蔵アーカイブの高精細スキャン画像そのものを本リポジトリへ直接同梱・再配布する場合は、事前に各所蔵機関の利用規約（パブリックドメイン表示・出典明記義務・商用利用可否等）を個別に確認し、本ファイルへ画像ごとの所蔵番号と利用条件を追記してください。

---

## 3. ビジュアル素材（AI 生成・プロシージャル描画）

| パス | 種別 | 生成・制作元 | ライセンス / 備考 |
|---|---|---|---|
| `public/assets/aistudio/*.webp` | **AI 生成 / スタジオ制作ビジュアル素材** | Google AI Studio ワークフローにより制作・WebP 最適化 | AI 生成素材であることを明示。実在の館蔵スキャン原図の再配布ではありません。 |
| `mobile/assets/prints/*.webp` | 盤面・錦絵カード用ベイク済み浮世絵風素材 | `tools/fetch_or_bake_prints.py` および Canvas 2D 浮世絵木版摺りシェーダーにより生成 | プロジェクト同梱オリジナル／プロシージャル生成アセット（MIT）。 |
| `mobile/assets/icon.svg` | アプリアイコン | プロジェクトオリジナル SVG | MIT License |

---

## 4. オフライン同梱フォント

| ファイル | 書体名 | ライセンス |
|---|---|---|
| `mobile/assets/fonts/shippori-mincho-b1-600.woff2` | Shippori Mincho B1 (SemiBold, subset) | SIL Open Font License 1.1 (OFL-1.1) |
| `mobile/assets/fonts/shippori-mincho-b1-800.woff2` | Shippori Mincho B1 (ExtraBold, subset) | SIL Open Font License 1.1 (OFL-1.1) |
| `mobile/assets/fonts/yuji-syuku-400.woff2` | Yuji Syuku (Regular, subset) | SIL Open Font License 1.1 (OFL-1.1) |

ライセンス全文は [`mobile/assets/fonts/OFL.txt`](mobile/assets/fonts/OFL.txt) に同梱しています。
