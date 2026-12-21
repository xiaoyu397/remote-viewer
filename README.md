# Remote Viewer

**A browser-based remote file explorer and visualization tool for 3D Gaussian Splatting, panoramic imagery, and multimedia.**

面向三维重建、计算机视觉及远程 GPU 服务器开发场景的轻量级 Web 文件预览工具。通过浏览器直接访问服务器上的实验输出，无需逐个手动下载文件或启动桌面图形环境。

![Version](https://img.shields.io/badge/version-4.0-blue)
![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933)
![Rendering](https://img.shields.io/badge/rendering-WebGL2-orange)
![FFmpeg](https://img.shields.io/badge/video-FFmpeg-007808)

## Features

- **3D Gaussian Splatting** — 基于 Three.js 和 Spark 的高斯泼溅渲染，支持原点视角、全局环绕、第一人称漫游、相机坐标显示及 FOV 调节。
- **360° Panorama** — 支持等距柱状投影全景图，可在普通图片与全景模式之间切换。
- **Media Preview** — 支持图片、视频、音频在线预览；视频提供 FFmpeg 兼容转码及缓存。
- **HTML Preview** — `.html`、`.htm` 支持网页、交互和源码三种预览模式，默认禁止 JavaScript。可信报告可点击 **启动 Server**，在新标签页通过 HTTP 加载本地数据、脚本和子页面。
- **Text Preview** — 支持代码、配置文件、日志等 UTF-8 文本的只读预览。
- **Tensor Preview** — 支持 `.torch`、`.pt`、`.pth` 检查点，浏览嵌套结构、筛选张量、选择多维切片，并在数值表格与二维热力图之间切换。
- **Archive Preview** — 支持 ZIP 和常见 TAR 压缩包，浏览包内目录、搜索文件、预览文本和图片，以及下载单个文件。
- **Markdown Preview** — 打开 `.md` 或 `.markdown` 文件后，勾选文件栏的 **渲染 Markdown** 查看 GitHub 风格的标题、表格、任务列表和代码高亮，取消勾选即可查看原文。支持 README 中的居中 HTML 标题、图片和内嵌视频，媒体相对路径按文档所在目录解析。
- **Markdown Editor** — 点击 **编辑 Markdown** 进入类似文档应用的所见即所得编辑界面，支持 `/` 插入菜单、选中文字后的格式工具栏、标题、列表、待办、表格、代码和链接。可切换源码模式，并将 Markdown 保存回服务器原文件。
- **File Explorer** — GitHub 风格的多级目录树与文件预览，支持系统浅色和深色主题。拖动目录栏右边框可调整宽度，聚焦边框后也可用方向键调整。浏览器会记住宽度。
- **多模型预览与窗口布局** — 同一页面可打开多个 3DGS 模型，支持单窗口查看当前模型或并排网格查看全部模型；每个模型独立保存相机视角和控制器，切换布局不会主动销毁模型视窗。服务器 GPU 会话闲置约 90 秒后会按资源回收策略关闭，恢复时可能需要重新加载。

## Supported Formats

| Category | Formats | Notes |
| --- | --- | --- |
| Gaussian Splatting | PLY, SPLAT, KSPLAT, SPZ, SOG | 依赖 Spark 对具体模型编码的支持；PLY 应包含兼容的 GS 属性 |
| Images | JPG, JPEG, JFIF, PNG, WebP, BMP, GIF, AVIF, ICO, TIFF, HEIC, HEIF | 实际解码能力取决于浏览器 |
| Panoramas | 浏览器可解码的图片 | 推荐 2:1 等距柱状投影 |
| Video | MP4, WebM, OGV, MOV, M4V, MKV, AVI | 原生播放或 FFmpeg 兼容转码 |
| Audio | MP3, WAV, OGG, FLAC, M4A | 依赖浏览器解码能力 |
| PyTorch 检查点 | TORCH, PT, PTH | 结构树、张量元信息、数值切片、二维热力图；需要可选的 Python/PyTorch 环境 |
| 压缩包 | ZIP, TAR, TAR.GZ, TGZ, TAR.BZ2, TBZ2, TAR.XZ, TXZ | 包内目录、文本和图片预览，单文件下载；需要 Python 3 标准库 |
| Text | TXT, JSON, JSONL, CSV, LOG, Markdown, Python, JavaScript, YAML, XML, Shell, C/C++ 等 | UTF-8，默认预览前 2 MiB |

## Quick Start

### 服务器快速启动（预编译包）

如果服务器已有 Node.js 22.4 或更高版本，下载预编译包即可启动。发布包包含网页和服务端的 npm 运行依赖。建议解压到独立的程序目录，将模型保存在单独的数据目录中。

```bash
curl -fL --retry 3 -o remote-viewer.tar.gz https://github.com/xiaoyu397/remote-viewer/releases/latest/download/remote-viewer.tar.gz
tar -xzf remote-viewer.tar.gz
node remote-viewer/server.mjs --root /data --port 8080
```

将 `/data` 替换为模型目录。也可以从 [GitHub Releases](https://github.com/xiaoyu397/remote-viewer/releases) 下载指定版本和 SHA-256 校验文件。服务器 GPU 渲染使用系统 Chromium 和 GPU 驱动；视频转码和检查点预览分别使用已有的 FFmpeg 和 Python/PyTorch 环境。

### Requirements

- Node.js 22.4 或更高版本。仅从源码构建时需要 npm。
- 支持 WebGL2 的现代浏览器，建议启用硬件加速。
- FFmpeg（可选，用于兼容视频播放），需要包含 libx264 和 AAC 编码器。

### PyTorch 张量预览

此功能复用服务器上的 Python/PyTorch 环境，不会给 Remote Viewer 的 npm 安装或发布包增加 PyTorch 依赖。需要 PyTorch 2.6 或更高版本，CPU 版即可，不需要 CUDA 或服务器 GPU。默认使用 `python3`；若训练环境已有 PyTorch，可指定其解释器：

```bash
CHECKPOINT_PYTHON=/path/to/venv/bin/python npm start -- --root /data
```

使用预编译包时，同样可以指定解释器：

```bash
CHECKPOINT_PYTHON=/path/to/venv/bin/python node remote-viewer/server.mjs --root /data --port 8080
```

打开 `.torch`、`.pt` 或 `.pth` 后：

1. 展开字典、列表和元组，查看模型权重、优化器状态及其他字段。也可以按名称筛选张量。
2. 选择张量，查看形状、数据类型和元素数量。文件打开时只读取元信息，不会自动加载全部张量数值。
3. 指定行轴、列轴以及其他维度的索引，设置起始行列和窗口大小，点击 **读取切片**。
4. 在 **数值表格** 与 **热力图** 之间切换。统计信息只针对本次显示的切片；热力图按当前切片的有限数值范围着色。

标量和一维张量也可以查看；超过 JavaScript 安全整数范围的整数以字符串传输，保留表格中的精确值。`NaN` 和正负无穷会单独标记。二维数组的含义由原项目决定，预览器不会仅凭形状把它认定为图片或点云。

预览限制：

- 结构树最多显示 10,000 个节点、32 层嵌套；超出时显示截断提示。
- 单次切片最多 4,096 个元素，每个显示维度最多 128 个；可以更改起点继续查看。
- 现代 `torch.save` 文件的数值读取使用 CPU 内存映射，按所选窗口访问数据。旧格式仅在文件不超过 64 MiB 时允许读取数值。
- 同时最多执行两个读取任务，每个任务最多 60 秒；切换文件或张量会取消旧请求。
- 文件在预览期间被训练程序覆盖时，切片请求会提示重新读取文件，避免把旧字段对应到新数据。

支持 `torch.save` 保存的普通张量、`state_dict` 和包含基础类型的嵌套检查点。复数等不支持数值视图的张量只显示元信息。部分稀疏或量化检查点因 PyTorch 的元信息加载限制，整个文件可能无法预览；不会为此绕过 PyTorch 校验。完整模型、自定义 Python 对象、TorchScript 和损坏文件也不保证兼容。可先在原项目的可信环境中导出普通张量或 `state_dict`。

读取始终使用 `weights_only=True`，不会自动切换为不受限的反序列化，也不会运行模型推理。元信息读取使用 `FakeTensorMode`；数值读取使用独立进程并限制返回规模。`weights_only=True` 不能保证任意不可信文件都安全，仍应只浏览可信来源的检查点。

### 一条命令管理源码服务（Linux + uv）

源码安装提供可执行管理脚本 `rv`，需要 Linux、Python 3.10+、Git 和 uv，不依赖 systemd。初次切换时先手动停止同端口旧后端；脚本不会杀死不由它启动的进程。

```bash
# 第一次：指定数据根目录和内部端口（仅监听 127.0.0.1）
./rv start --root /data --port 8080

# 以后：一条命令拉取、同步、构建和重启，沿用上次配置
./rv update

./rv start
./rv stop
./rv restart
./rv status
./rv logs
```

使用反向代理的服务器可首次执行 `./rv start --root / --port 3011`，外部端口 3010 及认证代理不需要变动。不要公开裸 Viewer 端口；隐藏文件默认禁止读取。必要时可显式传入 `--allow-hidden` 或 `--no-allow-hidden`、`--no-server-gpu`；成功启动后保存设置。

重启时先向经过身份校验的自有进程组发送 SIGTERM；10 秒后仍有残留则发送 SIGKILL 并再等待最多 5 秒。支持恢复旧 nodejs-wheel 包装器退出后残留的 Node 子进程。新版本直接启动实际 Node 可执行文件并记录会话标记，不按端口杀进程、不影响外部认证代理；身份无法验证时拒绝发送信号。

脚本自动生成首次缺失的 uv.lock（后续使用 --locked），隔离项目 .venv，只有 npm 锁文件、Node 版本或安装状态变化时才重装 npm 依赖。更新会在独立目录构建前端，成功后停止自己管理的后台服务、切换构建结果并检查 HTTP 启动状态。配置、进程记录及日志位于 .rv/，不会提交到 Git。更新失败不会主动停止仍运行的旧后端，但依赖和源码可能已经改变；不是完整事务或自动版本回滚。服务不依赖当前终端，但机器重启后需要重新执行 start。日志命令按 Ctrl+C 仅退出日志查看。

### 使用 uv 管理源码运行环境（手动方式）

无需全局安装 Node.js 或 npm。uv 将第三方 `nodejs-wheel` 的 Node.js 24 LTS 和 npm 安装在本仓库的 `.venv` 中，与训练环境隔离；Node.js 24 与发布 CI 一致。需要 uv 和 Python 3.10+。PyPI 源与 Streaming SHARP 一致：火山引擎、清华、官方 PyPI；npm 使用独立的 registry，由现有 `package-lock.json` 锁定依赖。

```bash
cd ~/workspace/remote-viewer
# 若尚无 uv.lock，首次生成并提交它（已有锁文件时跳过）
test -f uv.lock || uv lock
uv sync --locked
uv run --locked node --version
uv run --locked npm --version
uv run --locked npm ci --registry=https://registry.npmmirror.com
uv run --locked npm run build
uv run --locked npm start -- --root ~/workspace --port 8080
```

也可以用 `uv run --locked node server.mjs --root ~/workspace --port 8080` 启动。uv 锁定 Python 分发包及其索引来源，npm 锁定 JavaScript 依赖，两者不能互相替代。PyPI 镜像优先级写入 `pyproject.toml`；锁文件记录实际解析到的索引和版本，不保证所有镜像不可用时仍可安装。升级 Node.js 小版本时运行 `uv lock --upgrade-package nodejs-wheel --upgrade-package nodejs-wheel-binaries`，检查并提交更新后的锁文件。

张量预览继续复用已有训练环境，不在 viewer 的 uv 环境中安装 PyTorch：启动时设置 `CHECKPOINT_PYTHON=/path/to/training/.venv/bin/python`。压缩包预览可使用 uv 环境的 Python。服务器 GPU 和 FFmpeg 仍依赖系统环境。

### 从源码构建

```bash
git clone https://github.com/xiaoyu397/remote-viewer.git
cd remote-viewer
npm install
npm run build
```

网络受限时，可尝试使用 npm 镜像：

```bash
npm install --registry=https://registry.npmmirror.com --prefer-offline --no-audit --no-fund
npm run build
```

### Start the server

```bash
npm start -- --root /data --port 8080
```

将 `/data` 替换为实际需要预览的服务器目录。默认仅监听服务器本地地址。

| Argument | Default | Description |
| --- | --- | --- |
| `--root` | `.` | 文件浏览根目录 |
| `--port` | `8080` | HTTP 服务端口 |
| `--host` | `127.0.0.1` | 服务监听地址 |
| `--allow-hidden` | 关闭 | 允许客户端读取隐藏文件；需在目录勾选显示选项 |
| `--no-server-gpu` | 关闭此选项 | 禁用服务器 GPU 渲染，仅使用本机浏览器 |

### Remote access

推荐通过 SSH 端口转发访问。在本地电脑执行：

```bash
ssh -N -L 8080:127.0.0.1:8080 user@server
```

随后打开 [http://localhost:8080](http://localhost:8080)。

使用 VS Code Remote SSH 时，也可以在 **Ports** 面板转发服务器的 8080 端口，并在浏览器中打开。

## 文件显示选项

文件侧栏提供 **显示隐藏文件** 和 **显示软链接** 两个独立选项。隐藏文件默认关闭，软链接默认开启，浏览器记住选择。软链接仅可进入启动根目录内的普通文件或目录；失效、越界、循环链接标为不可访问，不显示目标绝对路径。隐藏文件需要服务器启动时显式添加 `--allow-hidden`，再勾选侧栏选项。

```bash
uv run --locked npm start -- --root / --port 8080 --allow-hidden
```

启用该参数后，隐藏文件的读取权限对所有可以访问服务的客户端开放，勾选框只是目录显示过滤器，并不是访问控制。根目录 `/` 可能包含凭据和系统文件，请仅在可信的 SSH 隧道环境使用。隐藏文件和软链接路径不支持 Markdown 在线编辑。打开文件或工作区预览链接时自动开启软链接显示，不依赖此前的浏览器设置；隐藏文件仍需服务器允许并手动开启显示。根目录、真实路径、循环链接检查和外部认证均不变。

## 文件夹工作区

点击侧栏 Open Folder 可浏览或输入服务器目录（绝对路径或相对于启动根目录的路径）。只能打开 `--root` 范围内的可见文件夹，不会改变服务器根目录。右键文件或文件夹可复制绝对路径、相对于当前工作区的路径；右键文件夹还可直接打开为工作区。已打开的预览标签保持不变。

## 文件预览链接

每个文件都可以通过主页面的独立链接打开，例如 `https://viewer.example/?file=outputs%2Fscene.ply&folder=outputs`。`file` 是相对于服务器 `--root` 的文件路径，`folder` 是可选的目录工作区；图片全景模式使用 `pano=1`。打开链接后保留左侧目录栏，并展开、选中工作区中的目标文件。链接使用相同的预览入口，适用于 3DGS、图片、视频、音频、检查点和文本等文件。

打开或切换文件时，地址栏会同步更新，可以直接复制地址；也可以点击文件工具栏的 **复制预览链接**，或右键文件选择 **Copy Preview Link / 复制预览链接**。目录中的文件支持 Ctrl/Cmd 点击或中键在新标签页打开。刷新、浏览器前进和后退都会恢复链接对应的文件与工作区，关闭最后一个文件标签会清除地址中的文件参数。

链接会自动编码中文、空格和特殊符号，请使用生成的完整链接。其他人需要能访问同一 Remote Viewer 服务地址，并拥有该服务原本要求的访问权限；链接不会上传文件，也不会扩大 `--root` 的访问范围。不存在或不可访问的文件会显示错误，并保留目录栏供重新选择。

## HTML 网页预览

### 在新标签页启动 HTML Server

要打开会读取 `metrics.json` 或跳转到其他页面的实验报告，请在左侧选择入口文件（例如 `run_001/report.html`），点击 **启动 Server**，确认信任该目录后会自动打开新标签页。在原工具栏点击 **进入 Server** 可再次打开，点击 **停止 Server** 会立即拒绝后续请求。报告文件更新后刷新新标签页即可读取最新内容。

每个会话将入口文件所在目录挂载为只读静态站点，复用 Viewer 的 HTTP 端口，无需运行额外命令或转发新端口。支持相对路径、子目录的 `index.html`、图片、CSS、JavaScript、ES 模块和 `fetch('./metrics.json')` 等请求。把资源放在入口目录下，使用相对路径。此功能不执行 Python、Node.js 等服务端程序。

- 仅为可信目录启动。脚本可读取此目录及子目录内受支持的静态文件，包括 JSON、CSV、TXT 和模型数据。隐藏资源、越界软链接、Viewer API 和外部 CDN 不开放给脚本。请勿分享临时服务地址。
- 关闭报告标签页后可继续访问该会话。闲置 30 分钟或重启 Viewer 后失效，最多同时保留 64 个会话。停止服务不会清除已加载到浏览器中的内容。
- 反向代理需转发 `/api/html-server` 及子路径，保留请求的 Origin 和响应的安全头。若匿名资源请求需要登录，Viewer 会自动启用代理兼容模式，由已登录页面读取资源。此模式支持普通相对链接、GET fetch 和使用相对路径的静态模块导入，沿用内嵌预览的打包限制。XHR、运行时拼接的模块路径和动态创建的图片等可能无法加载。

### 内嵌预览

打开 `.html` 或 `.htm` 后，从文件工具栏选择 **网页预览**、**交互预览（JavaScript）** 或 **源代码**。网页预览默认关闭脚本；交互模式需明确确认，只用于自己生成或信任的报告。模式切换不修改服务器文件。网页模式支持全屏，源码最多预览 2 MiB，网页最多 32 MiB。

HTML 由已经登录的 Viewer 主页面读取，报告目录中的图片、CSS 和普通 JavaScript 通过原有认证代理加载，嵌入 sandbox iframe。无需为图片重新输入令牌，也不会把 Cookie、令牌或任意文件读取接口交给报告。点击报告图片在 Viewer 内弹出大图。默认仅执行受 CSP nonce 限制的图片放大桥接脚本，报告自己的脚本仍关闭；交互模式才允许报告脚本执行。iframe 无同源权限，禁止网络请求、外部 CDN、表单、弹窗、嵌套框架或顶层导航。软链接目标必须位于报告目录内；单个资源最大 32 MiB，总下载资源最大 128 MiB，最多 512 个资源。普通超链接不跳转。交互模式可能消耗资源或尝试自行导航，仅用于可信报告。

Plotly、ECharts 和 Chart.js 等报告建议将 JavaScript 内嵌或与报告放在同一目录；依赖 CDN、fetch/XHR、ES Module 跨源加载、eval 或其他高级能力的页面可能无法运行。旧版 /model 文件下载接口仍只提供原始文件，不将 HTML 作为可执行网页发送。认证反向代理需允许 /api/html-preview 路径供已登录主页面访问；无需修改认证 Cookie 策略。暂不支持 CSS @import、响应式 srcset、跨目录或外部资源；报告的 HTML 文档外层属性可能简化。

## Markdown 编辑

在左侧目录打开 `.md` 或 `.markdown` 文件，点击文件栏的 **编辑 Markdown**。文档模式中可以直接修改排版后的内容，输入 `/` 插入标题、引用、列表、待办、表格、代码块或图片链接；选中文字可使用浮动工具栏设置加粗、斜体、删除线、行内代码和链接，也可使用顶部格式栏。图片可填写网络地址或相对于当前 Markdown 文件的路径，保存时保留原始相对路径。

点击 **源码** 可以直接编辑 Markdown，点击 **文档** 返回所见即所得模式。包含 HTML、文档头信息、引用式链接、脚注或部分扩展语法的文件会使用源码模式并说明原因，以保留这些内容。文档模式的实际编辑可能规范化 Markdown 排版写法；仅打开编辑器、切换模式或撤销至初始内容，不会自动改写文件。

点击 **保存** 或按 `Ctrl+S` / `⌘S` 写回服务器原文件，状态栏会显示 **未保存**、**正在保存** 或 **已保存**。本功能使用手动保存。退出编辑、切换文件、关闭文件标签或浏览器前进后退时，若仍有未保存修改，会先提示；刷新或关闭页面也会触发浏览器的未保存提醒。左侧目录、文件标签和可复制的文件链接保持可用。

保存会检查文件版本。如果文件已被另一个窗口或服务器程序修改，会保留当前草稿并提示冲突，可 **下载草稿** 后 **重新加载** 最新文件。网络或权限错误也会保留编辑内容，便于重试。草稿保留在当前页面内，尚未保存时请勿强制关闭页面。

在线编辑支持 `--root` 范围内已经存在的可见 UTF-8 Markdown 普通文件，最大 **2 MiB**。大文件仍可预览和下载，截断预览不会被写回；隐藏路径、符号链接、非 Markdown 文件和只读文件不允许保存。服务进程需要原文件及所在目录的写入权限，写入通过同目录临时文件原子替换。远程访问沿用服务的访问边界，反向代理需保留浏览器访问使用的 Host 以通过同源校验。

编辑器基于 Milkdown Crepe，点击编辑时才加载，脚本、样式和图标均随构建打包，不依赖运行时 CDN。预编译发行包包含编辑功能，服务器端无需额外安装编辑器依赖。

## 压缩包预览

点击 `.zip`、`.tar`、`.tar.gz` / `.tgz`、`.tar.bz2` / `.tbz2`、`.tar.xz` / `.txz` 文件，可以在原来的预览区浏览包内目录、筛选文件、查看大小，并预览文本和图片。左侧服务器目录和地址栏中的压缩包链接保持可用，刷新链接可以重新打开压缩包。

压缩包读取使用服务器上的 Python 3 标准库，无需安装额外的 pip 包。默认使用 `python3`，也可以在启动前指定解释器：

```bash
ARCHIVE_PYTHON=/path/to/python3 node remote-viewer/server.mjs --root /data --port 8080
```

文本、代码、Markdown 和 HTML 在包内按纯文本显示，最多预览前 2 MiB；常见位图可以直接查看。其他格式可以下载单个成员后打开，单个成员的完整读取和下载上限为 32 MiB。超过此大小时，可以使用文件栏的 **下载** 按钮下载原始压缩包。目录最多展示前 10,000 个条目，较大的目录在界面中分页显示。

预览按需读取包内内容，无需预先解压到服务器目录。加密文件、链接及异常路径条目会标注不可读取；损坏文件或超过读取限制时会显示原因，仍可选择其他文件。RAR、7z 和分卷压缩包暂不支持包内预览。

## 同时查看多个 3DGS 模型

依次点击文件树中的 `.ply` 或其他支持的高斯模型，每个文件都会打开独立视窗。每个视窗有自己的相机和工具栏，点击标题或画面即可选中。切到其他文件再返回时会保留模型和视角。用标签上的 × 关闭视窗并释放资源。模型数量越多，显存需求越高。

首次打开模型时默认使用服务器 GPU。如果服务器无法建立渲染会话或视窗名额已满，默认模式会提示并自动切换到本机 GPU。在配有 GPU 的 Linux 服务器上，可安装支持硬件 WebGL2 的 Chromium 和相应的 EGL/OpenGL 驱动，以有 GPU 访问权限、可运行 Chromium 沙箱的普通用户启动服务：

```bash
npm install
npm run build
npm start -- --root /data --port 8080
```

默认浏览器路径为 `/usr/bin/chromium`，其他位置可设置 `GPU_CHROMIUM`。可用视窗的 **渲染** 菜单手动切换 GPU；同一浏览器标签页内新开的模型会沿用最近一次手动选择。显式选择服务器 GPU 后，连接失败时会显示错误并提供重试。服务器读取模型，在服务器 GPU 上绘制后通过当前 HTTP 连接回传 JPEG 帧，支持沿用 SSH 端口转发。每个服务实例最多同时使用 4 个远程视窗，单窗帧率上限约 12 帧/秒，最长边 1600 像素。空闲约 90 秒后回收会话，恢复预览时会重新加载。实际流畅度取决于模型、服务器和网络延迟。

### 对照同一帧的高斯渲染

1. 打开一个 PLY，例如 Streaming SHARP 的 `teacher.ply`，点击 **读取相机**。Viewer 依次合并模型目录下的 `supervision/cameras.json`、`holdout/cameras.json` 和 `cameras.json`，重复帧保留第一份。也可用 **导入 JSON** 从本机选择单个相机文件（最多 2 MiB）。服务器 GPU 模式会将当前帧的相机参数发送给渲染服务。
2. 选择实验帧，例如第 15 帧。Viewer 会锁定 OpenCV 相机的位姿、两个焦距、主点和画幅，暂停漫游并忽略模型翻转。选 **自由视角** 可恢复此前的相机和控制方式。
3. 在 **滤波** 菜单中切换下列模式，无需重载模型。比较时请保持同一个 GPU 后端及相同的渲染分辨率。要对照训练前后，可再打开 `alignment.ply`，选同一个帧号和滤波模式。

| 模式 | preBlurAmount | blurAmount | 用途 |
|---|---:|---:|---|
| Spark 默认 | 0 | 0.3 | 扩大屏幕上的高斯并补偿峰值不透明度 |
| gsplat Classic 兼容 | 0.3 | 0 | 模拟 gsplat classic 的投影扩张，不降低峰值不透明度 |
| 无扩张 | 0 | 0 | 检查未经扩张的高斯能覆盖多少画面 |

三种模式均由 Spark 绘制。Classic 只对齐滤波设置，PLY 编码、排序、颜色处理和服务器 JPEG 压缩仍会影响对比。锁定时底栏显示渲染尺寸。超过限制时显示「原尺寸 → 实际尺寸」。服务器 GPU 最长边 1600、最多 144 万像素，本机 GPU 最长边 4096、最多 8388608 像素。窗口缩放只改变显示尺寸。

相机文件支持 `{"cameras":{"15":…}}`、按帧号直接索引、`pair` 与 `evaluation` 分组或单个相机对象。每个相机须包含 `K`（3×3 像素内参，无倾斜）、`camera_to_world`（4×4 OpenCV 位姿）、`width` 和 `height`。位姿须与 PLY 使用同一世界坐标系及尺度。

## Gaussian Splatting Controls

| Control | Action |
| --- | --- |
| Origin / 原点视角 | 相机回到 (0, 0, 0)，恢复默认朝向和 90° 垂直 FOV |
| Global / 全局视角 | 自动适配模型范围并进入环绕模式 |
| First Person / 第一人称 | 保持当前位置，切换到自由漫游 |
| Mouse drag | 第一人称下原地旋转相机；环绕模式下绕目标观察 |
| W / S | 沿相机朝向前进 / 后退 |
| A / D | 左移 / 右移 |
| Q / E | 沿所选坐标系的世界上方向下降 / 上升（OpenCV +Y / -Y，OpenGL -Y / +Y） |
| Shift | 四倍移动速度 |
| Mouse wheel | 第一人称下调节 FOV；环绕模式下缩放 |
| FOV slider | 调节垂直视场角，20°–120° |
| Flip / 翻转 | 绕 X 轴翻转模型 |
| Fullscreen | 全屏查看 |

键盘移动在第一人称模式下生效。若快捷键无效，请先点击渲染窗口。

默认原点视角采用 OpenCV 相机坐标约定（朝向 +Z，上方 -Y），可在每个视窗切换 OpenGL（朝向 -Z，上方 +Y）。切换会重置相机；模型原始世界坐标保持不变，底层仍使用 Three.js。标准 GS PLY 通常不包含初始相机位姿，因此原点不一定等于训练相机位置；如视图不正确，请尝试全局视角或翻转模型。

## Video Compatibility

V4.0 引入 FFmpeg 兼容播放机制：

1. 优先尝试浏览器原生播放。
2. 解码失败时自动请求兼容转码，也可手动点击 **兼容播放 (FFmpeg)**。
3. 在服务器 CPU 上转换为 H.264 / YUV420P 视频及 AAC 音频（若存在音轨）。
4. 转码完成后使用 HTTP Range 播放，并在当前服务进程中复用缓存。

检查 FFmpeg：

```bash
ffmpeg -version
```

Ubuntu / Debian 安装示例：

```bash
sudo apt install ffmpeg
```

也可以通过环境变量 `FFMPEG` 指定可执行文件路径。

当前版本限制同时运行一个转码任务，单任务超时为两小时。缓存位于服务启动时打印的系统临时目录；停止服务后可手动删除该目录。首次兼容播放需要等待转码完成，原始文件不会被覆盖。

## Project Structure

```text
remote-viewer/
├── index.html        # 主界面
├── app.js            # 文件浏览、标签页及媒体预览
├── src.js            # GS 渲染及相机控制
├── server.mjs        # HTTP 服务及文件访问
├── transcode.mjs     # FFmpeg 转码与缓存
├── pano.html         # 独立全景预览页面
├── public/
│   └── pano.html     # 集成全景预览页面
├── package.json      # npm 依赖与启动脚本
└── README.md
```

**Technology stack:** Node.js · Express · Vite · Three.js · Spark · WebGL2 · FFmpeg

## Updating

**免安装版**：点击页面右上角 **检查更新 → 更新并重启**。新版从官方 GitHub Release 下载，经 SHA-256 校验后安装到程序目录下的 `.updates/`。服务沿用原来的模型目录、端口及其他启动参数；新版启动失败时，启动器会重新运行旧版。之后仍使用原来的 `node remote-viewer/server.mjs` 命令启动。

在线安装适用于可写的免安装版程序目录，服务器需要 `curl`、`tar` 并能访问 GitHub。使用默认本机监听地址，从服务器本机或通过 SSH 端口转发访问 localhost，即可安装。外网访问时也可以更新：在启动服务前设置至少 32 字符的 `RV_UPDATE_TOKEN`，例如 `export RV_UPDATE_TOKEN=$(openssl rand -hex 32)`，使用安全方式保存该 Token，启动免安装版并在更新对话框输入 Token。推荐通过 HTTPS 反向代理访问（保留原始 Host），HTTP 会明文传输 Token。此 Token 仅授权升级，不保护文件预览。

**首次升级到带更新按钮的版本**：先将最新免安装包解压到一个新目录，停止旧服务，使用相同的模型目录和端口从新目录启动。

**uv 源码安装**：推荐使用 `./rv update` 一键更新并重启；如果未使用管理脚本，则停止旧服务后执行：

```bash
cd ~/workspace/remote-viewer
git pull --ff-only
test -f uv.lock || uv lock
uv sync --locked
uv run --locked npm ci --registry=https://registry.npmmirror.com
uv run --locked npm run build
uv run --locked npm start -- --root ~/workspace --port 8080
```

**源码安装（系统 Node.js）**：依赖变更时先执行 `npm ci`，然后构建并重启。

```bash
git pull
npm run build
```



## Security & Limitations

- 当前版本没有登录认证，不应直接暴露至公网；推荐使用 SSH 隧道或受信任的访问环境。
- 文件浏览限制真实路径位于指定根目录内，默认禁止读取点文件；显式启用 --allow-hidden 后可读取。仍应只将允许访问的数据放在该根目录下。
- 大型 GS 模型的加载性能取决于网络带宽、本地浏览器内存和 GPU 能力。
- 图片、音频及模型的特殊编码可能无法解码；视频兼容播放需要可用的 FFmpeg。
- 当前版本尚未完成全面的真实浏览器端集成测试。

## Contributing

欢迎通过 [Issues](https://github.com/xiaoyu397/remote-viewer/issues) 提交问题、功能建议及复现信息，也欢迎提交 Pull Requests。

## License

当前仓库尚未声明许可证。公开可见不代表已授予自由使用、修改或再分发的许可。

