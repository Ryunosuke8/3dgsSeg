# 3DGS Editor バックエンド 起動方法（詳細手順）

平面検出 API（FastAPI / uvicorn）。`http://0.0.0.0:8000` で起動します。

検出は 2 通り。まず動かすなら **軽量モード**、SpatialLM を使うなら **SpatialLM モード**。

| モード | 検出方法 | Python 環境 | 起動スクリプト |
| --- | --- | --- | --- |
| 軽量 | RANSAC のみ | `.venv`（venv） | `start.sh` / `start.bat` |
| SpatialLM | SpatialLM（失敗時 RANSAC にフォールバック） | conda `spatiallm`（torch + CUDA） | `start-spatiallm.sh` / `start-spatiallm.bat` |

> いずれも **WSL2 (Ubuntu) 上**で動かす前提です。Windows 側の `*.bat` は WSL(`Ubuntu-22.04`) に入って対応する `*.sh` を実行するラッパーです。

---

## 0. パスの前提（重要）

このプロジェクトは Windows 側に置かれており、WSL からは `/mnt/c/...` 経由でアクセスします。

| 場所 | パス |
| --- | --- |
| プロジェクト（Windows） | `C:\Users\goto\Desktop\3dgs-editor` |
| プロジェクト（WSL から） | `/mnt/c/Users/goto/Desktop/3dgs-editor` |
| バックエンド（WSL から） | `/mnt/c/Users/goto/Desktop/3dgs-editor/backend` |
| WSL のホーム | `/home/<あなたのユーザー名>`（`echo $HOME` で確認） |

> **SpatialLM 本体だけは `/mnt/c/...` ではなく WSL ネイティブ（`/home/<user>/SpatialLM`）に置いてください。** `/mnt/c` 配下は I/O が遅く、シンボリックリンク等で問題が出ることがあります。バックエンド自体は `/mnt/c` 上のままで構いません。

---

## 1. WSL Ubuntu を起動する

### 1-1. Ubuntu が入っているか確認（Windows PowerShell）

```powershell
wsl -l -v
```

`Ubuntu-22.04` のような行が表示されればOK。`STATE` は `Stopped` でも問題ありません（起動時に立ち上がります）。

- 何も出ない / Ubuntu が無い場合はインストール:

```powershell
wsl --install -d Ubuntu-22.04
```

（インストール後、初回はユーザー名・パスワード設定のため一度 Ubuntu を開く必要があります。）

### 1-2. Ubuntu のシェルに入る

PowerShell から:

```powershell
wsl -d Ubuntu-22.04
```

> ディストリ名が `Ubuntu-22.04` でない場合は、`wsl -l -v` で出た名前に読み替えてください。`*.bat` を使う場合も同様に、ファイル内の `-d Ubuntu-22.04` を実際の名前に変更します。

### 1-3. プロジェクト（バックエンド）ディレクトリへ移動

Ubuntu のシェル内で **絶対パス**で移動します:

```bash
cd /mnt/c/Users/goto/Desktop/3dgs-editor/backend
pwd        # /mnt/c/Users/goto/Desktop/3dgs-editor/backend と出ればOK
ls         # server.py / start.sh / start-spatiallm.sh などが見えるはず
```

---

## 2. 軽量モード（RANSAC のみ）

SpatialLM 不要。疎通確認や RANSAC 検出を試すとき向け。

### 2-1. 初回セットアップ（1 回だけ）

Ubuntu シェルで、バックエンドディレクトリにいる状態で:

```bash
cd /mnt/c/Users/goto/Desktop/3dgs-editor/backend
./setup-wsl.sh
```

`setup-wsl.sh` は次を行います:

- `sudo apt-get install python3-venv python3-pip`（sudo パスワードを一度聞かれます）
- `python3 -m venv .venv`（→ `/mnt/c/Users/goto/Desktop/3dgs-editor/backend/.venv` が作られる）
- `pip install -r requirements.txt`（fastapi / uvicorn / python-multipart）

> 実行権限エラーが出たら: `chmod +x setup-wsl.sh start.sh`
> 改行コード由来のエラー（`\r`）が出たら: `sed -i 's/\r$//' setup-wsl.sh start.sh`

### 2-2. 起動

```bash
cd /mnt/c/Users/goto/Desktop/3dgs-editor/backend
./start.sh
```

内部で `source .venv/bin/activate` 後、以下が実行されます:

```bash
uvicorn server:app --host 0.0.0.0 --port 8000 --reload
```

停止は `Ctrl + C`。

### 2-3. Windows から一発で起動したい場合

エクスプローラで `backend\start.bat` をダブルクリック、または PowerShell で:

```powershell
C:\Users\goto\Desktop\3dgs-editor\backend\start.bat
```

`start.bat` は WSL に入り、`wslpath` でこのフォルダの WSL パスを解決して `./start.sh` を実行します。

---

## 3. SpatialLM モード

conda 環境 `spatiallm`（torch + CUDA）と SpatialLM 本体が必要です。

### 3-1. 前提（一度だけ用意）

1. **conda（Miniconda/Anaconda）を WSL Ubuntu 内に導入**しておく（`conda` コマンドが使えること）。
   ```bash
   conda --version    # 出ればOK
   ```
2. **SpatialLM 本体を WSL ネイティブパスに clone**（既定の場所は `~/SpatialLM`）:
   ```bash
   cd ~
   git clone https://github.com/manycore-research/SpatialLM.git
   ls ~/SpatialLM/inference.py     # このファイルが存在すること
   ```
   → 絶対パスは `/home/<あなたのユーザー名>/SpatialLM`。`echo $HOME/SpatialLM` で確認できます。
3. **conda 環境 `spatiallm` を作成し、torch(CUDA) と SpatialLM の依存を導入**。
   - 具体的な依存（torch / torchsparse / flash-attn / open3d など）は **SpatialLM リポジトリの README に従ってください**。
   - 例（環境作成のみ。中身は SpatialLM の手順で）:
     ```bash
     conda create -n spatiallm python=3.11 -y
     conda activate spatiallm
     # ここで SpatialLM の手順どおり torch(CUDA), torchsparse, flash-attn, open3d 等を導入
     ```
   - 確認:
     ```bash
     conda activate spatiallm
     python -c "import torch; print(torch.__version__, torch.cuda.is_available())"
     ```
     `True` が出れば CUDA 有効。

### 3-2. 絶対パスの指定（SpatialLM の場所を変えた場合）

既定では `~/SpatialLM` を見ます。別の場所に置いた場合は環境変数で**絶対パス**を指定します。

一時的に指定して起動:

```bash
cd /mnt/c/Users/goto/Desktop/3dgs-editor/backend
export SPATIALLM_PATH="/home/<あなたのユーザー名>/path/to/SpatialLM"
export SPATIALLM_MODEL="manycore-research/SpatialLM1.1-Qwen-0.5B"
export CONDA_ENV="spatiallm"
./start-spatiallm.sh
```

恒久的に指定したい場合は `backend/.env`（`backend/env.example` をコピー）に記述:

```bash
cp env.example .env
# .env を編集（行頭の # を外す）:
#   SPATIALLM_PATH=/home/<あなたのユーザー名>/SpatialLM
#   SPATIALLM_MODEL=manycore-research/SpatialLM1.1-Qwen-0.5B
#   DETECTION_METHOD=auto
#   INFERENCE_TIMEOUT=600
#   CONDA_ENV=spatiallm
```

> パスは必ず**絶対パス**で。`~` は環境変数内では展開されないことがあるため、`/home/<user>/...` の形を推奨します。

### 3-3. 起動

```bash
cd /mnt/c/Users/goto/Desktop/3dgs-editor/backend
./start-spatiallm.sh
```

`start-spatiallm.sh` は自動で:

- 親シェルに残った `.venv`（`VIRTUAL_ENV`）を PATH から外し conda を優先
- `conda activate spatiallm`
- 使用中の python が `.venv` でないか検査（`still using .venv python` ならガード）
- `torch` と `torch.cuda.is_available()` を表示
- `fastapi uvicorn python-multipart` を念のため `pip install`
- `uvicorn server:app --host 0.0.0.0 --port 8000 --reload`

### 3-4. Windows から一発で起動

```powershell
C:\Users\goto\Desktop\3dgs-editor\backend\start-spatiallm.bat
```

---

## 4. 動作確認

別の Ubuntu ターミナル、または Windows のブラウザ/PowerShell で:

```bash
curl http://localhost:8000/health
```

- `"spatiallmReady": true` → SpatialLM 利用可能
- `"spatiallmReady": false` → RANSAC フォールバックで動作

詳細チェック / 直近の推論ログ:

```bash
curl http://localhost:8000/debug/spatiallm     # CUDA・依存・inference.py 有無の詳細
curl http://localhost:8000/debug/last-run      # 直近 SpatialLM 実行の stdout/stderr / warnings
```

ブラウザなら `http://localhost:8000/health` を直接開いてもOK（WSL の `0.0.0.0:8000` は Windows の `localhost:8000` から見えます）。

---

## 5. フロントエンドと接続

プロジェクトルート（Windows でも WSL でも可）で:

```bash
npm install      # 初回のみ
npm run dev      # Vite 開発サーバ（http://localhost:5173）
```

フロントは既定で `http://localhost:8000` のバックエンドへ接続します。変える場合はプロジェクトルートに `.env` を作成:

```
VITE_BACKEND_URL=http://localhost:8000
```

---

## 6. 環境変数

`backend/.env`（`backend/env.example` をコピー）または起動時 `export` で上書き可能:

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `SPATIALLM_PATH` | `~/SpatialLM` | SpatialLM リポジトリの**絶対パス**（WSL ネイティブ推奨） |
| `SPATIALLM_MODEL` | `manycore-research/SpatialLM1.1-Qwen-0.5B` | 使用モデル |
| `DETECTION_METHOD` | `auto` | `auto` / `spatiallm` / `ransac` |
| `INFERENCE_TIMEOUT` | `600` | 推論タイムアウト（秒） |
| `CONDA_ENV` | `spatiallm` | conda 環境名 |
| `SPATIALLM_PYTHON` | （空） | 推論サブプロセスの python を明示指定したい場合の絶対パス |

---

## 7. エンドポイント

| メソッド | パス | 説明 |
| --- | --- | --- |
| GET | `/health` | 稼働状況・SpatialLM 準備状況（フロントが 5 秒間隔でポーリング） |
| GET | `/debug/spatiallm` | CUDA / 依存関係 / `inference.py` の詳細チェック |
| GET | `/debug/last-run` | 直近 SpatialLM サブプロセスの stdout/stderr |
| POST | `/detect` | 平面検出（PLY を multipart `file` で送信） |

### `POST /detect` クエリパラメータ

| パラメータ | 既定値 | 説明 |
| --- | --- | --- |
| `method` | `auto` | `auto` / `spatiallm` / `ransac` |
| `y_up` | `true`(API既定) | 入力 PLY が Y-up か。**z-up 素材では `false`**（フロントは `false` を送信） |
| `metric_scale` | `1.0` | エディタで校正したメートル換算係数（m/ファイル単位）。SpatialLM 入力をこの倍率でメートル化 |
| `opacity_min` | `0.1` | これ未満（sigmoid 後の不透明度）のスプラットを除去しフローターノイズを低減 |
| `fallback` | `true` | SpatialLM 失敗時に RANSAC へフォールバック |
| `debug` | `false` | レスポンスに `debug` 情報を付加 |

例（Ubuntu シェルから、絶対パスの PLY を送信）:

```bash
curl -F "file=@/mnt/c/Users/goto/Desktop/scene.ply" \
  "http://localhost:8000/detect?method=auto&y_up=false&metric_scale=1.0&opacity_min=0.1"
```

> SpatialLM 入力の前処理として、`f_dc_*`（3DGS の SH DC 項）からの RGB 付与・`opacity` フィルタ・任意のメートルスケール／軸スワップが適用されます。適用結果は `warnings`（`?debug=true` または `/debug/last-run`）で確認できます。

---

## 8. トラブルシュート

| 症状 | 対処 |
| --- | --- |
| `wsl` が見つからない | Windows の「WSL」機能を有効化し `wsl --install` |
| `cd /mnt/c/...` で見つからない | パスのユーザー名・大文字小文字を確認。`ls /mnt/c/Users` で実在を確認 |
| `Permission denied`（`./start.sh`） | `chmod +x start.sh setup-wsl.sh start-spatiallm.sh` |
| `bad interpreter` / `\r` エラー | `sed -i 's/\r$//' *.sh`（Windows の改行を LF に変換） |
| `.venv not found` | 先に `./setup-wsl.sh` を実行 |
| `conda not found` | Windows ではなく **WSL Ubuntu 内**で実行。conda 未導入なら Miniconda を導入 |
| `still using .venv python`（SpatialLM 時） | そのターミナルで `deactivate` してから `./start-spatiallm.sh` 再実行 |
| `spatiallmReady: false` | `/debug/spatiallm` で torch / CUDA / `inference.py`（`SPATIALLM_PATH` 配下）を確認 |
| ポート 8000 が使用中 | 既存プロセス停止、または `uvicorn ... --port 8001` に変更（フロントの `VITE_BACKEND_URL` も合わせる） |
| CORS エラー | フロントは `5173` / `5174` を許可済み。別ポートは `server.py` の `allow_origins` に追加 |
