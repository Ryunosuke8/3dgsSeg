# 3DGS Editor

3D Gaussian Splatting（`.ply`）をブラウザで表示・確認し、メートルスケール校正と構造平面（床・天井・壁）検出を行うエディタです。

フロントエンドは **React + TypeScript + Vite + Babylon.js**、平面検出のバックエンドは **FastAPI**（SpatialLM または RANSAC）。

---

## 主な機能

- **3DGS / PLY 読み込み** — `GaussianSplattingMesh` として GPU 展開。ドラッグ&ドロップ対応。
- **品質（サンプリング）切替** — 高 / 中 / 低 / 最低で頂点を間引き、VRAM・描画負荷を調整。
- **z-up → y-up 補正** — z-up で撮影された点群を Babylon の y-up 表示へ自動回転（表示のみ）。
- **シーン環境** — 紫背景・1m グリッド・XYZ ギズモ（細め・小さめ）。
- **SH トグル** — 球面調和（視点依存カラー）の ON/OFF。視点依存の白飛びを切り分け・抑制。
- **メートル校正** — 実寸表示／既知高さ入力／**グリッド上で XYZ 軸に線を引いて 1m を指定**する計測ツール。校正値は平面検出（SpatialLM）にも反映。
- **平面検出** — バックエンドの SpatialLM（フォールバック RANSAC）／ローカル RANSAC。床・天井・壁を可視化。

---

## 技術スタック

| 領域 | 使用技術 |
| --- | --- |
| フロント | React 18, TypeScript 5, Vite 6, Babylon.js (`@babylonjs/core` 7.x) |
| バックエンド | Python, FastAPI, uvicorn, numpy（+ SpatialLM / torch + CUDA は任意） |
| 実行環境 | バックエンドは WSL2(Ubuntu) 想定 |

---

## クイックスタート

### 1. フロントエンド

```bash
npm install
npm run dev          # http://localhost:5173
```

ブラウザで開き、`.ply` をドラッグ&ドロップ（または「PLY ファイルを開く」）。

> 平面検出を使わない（表示・校正のみ）ならフロントだけで動作します。検出時はバックエンド未起動でもローカル RANSAC にフォールバックします。

### 2. バックエンド（平面検出 API）

WSL Ubuntu で:

```bash
cd backend
./setup-wsl.sh       # 初回のみ（軽量モード: .venv 作成）
./start.sh           # http://0.0.0.0:8000
```

SpatialLM を使う場合は `./start-spatiallm.sh`（conda `spatiallm` 環境が必要）。
**詳細・Windows からの起動・環境変数・エンドポイントは [`backend/README.md`](backend/README.md) を参照。**

---

## 使い方

| 操作 | 内容 |
| --- | --- |
| 左ドラッグ | カメラ回転 |
| 右ドラッグ | パン |
| スクロール | ズーム |
| Ctrl + スクロール | スプラットのスケール変更（ズームとは独立） |
| ツールバー「品質」 | 高 / 中 / 低 / 最低 |
| ツールバー「SH」 | 視点依存カラーの ON/OFF（白飛び対策） |
| ツールバー「平面検出」 | 床・天井・壁を検出・表示/非表示 |
| 左下「メートル校正」 | 実寸表示・高さ入力・線引き計測でスケールを 1m 基準に |

### メートル校正（推奨フロー）

1. PLY 読み込み後、左下パネルで現在の実寸（幅×奥行×高さ）を確認。
2. グリッド（1マス=1m）を見ながら次のいずれかで合わせる:
   - スケール値を直接入力 / ラベルを左右ドラッグ / Ctrl+スクロール
   - 既知の高さ（例 2.5m）を入力
   - **「📏 線を引いて 1m を指定」** → グリッド上でドラッグし、XYZ 軸に沿った線の長さを 1m として基準化
3. その状態で「平面検出」すると、校正済みメートルスケールで SpatialLM 推論が走ります。

---

## プロジェクト構成

```
3dgs-editor/
├─ src/
│  ├─ App.tsx                      # 画面統合・状態管理
│  ├─ hooks/useBabylonScene.ts     # Babylon シーン・読み込み・スケール・計測・検出
│  ├─ components/
│  │  ├─ Viewer.tsx                # canvas ラッパー
│  │  ├─ Toolbar.tsx               # 読み込み/品質/SH/平面検出
│  │  ├─ ScalePanel.tsx            # メートル校正 UI
│  │  ├─ InfoPanel.tsx / AlignPanel.tsx / DropZone.tsx
│  └─ utils/
│     ├─ backendApi.ts             # /detect 等の API クライアント
│     ├─ babylonSceneEnvironment.ts# 背景・グリッド・ギズモ
│     ├─ subsamplePLY.ts / extractPLYPositions.ts / detectPlanes.ts ...
├─ backend/                        # FastAPI 平面検出（詳細は backend/README.md）
│  ├─ server.py                    # /health, /detect, /debug/*
│  ├─ spatiallm_runner.py          # SpatialLM 入力前処理・推論・出力整形
│  ├─ detect_planes.py             # RANSAC フォールバック
│  └─ ply_utils.py / ply_preprocess.py / config.py
├─ 3dgs-features-impl.md           # 表示・スケール・サンプリングの実装ガイド
└─ README.md
```

---

## 設定（環境変数）

- フロント: ルートに `.env` を作成して `VITE_BACKEND_URL=http://localhost:8000`（既定値同じ）。
- バックエンド: `backend/.env`（`backend/env.example` 参照）で `SPATIALLM_PATH` などを設定。詳細は [`backend/README.md`](backend/README.md)。

---

## スクリプト

| コマンド | 内容 |
| --- | --- |
| `npm run dev` | Vite 開発サーバ |
| `npm run build` | 型チェック + 本番ビルド |
| `npm run preview` | ビルド結果のプレビュー |

---

## メモ / 既知の制約

- 均等サンプリングは空間密度を考慮しない単純間引き（確認用途には十分）。
- ローカル/フォールバック RANSAC の床・天井判定は Y-up 前提のため z-up データでは精度が落ちる場合あり（主経路の SpatialLM は z-up で処理）。
- SpatialLM 入力は前処理で `f_dc`→RGB 付与・`opacity` フィルタ・メートルスケールを適用（適用内容は `/debug/last-run` の `warnings` で確認可能）。
