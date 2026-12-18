# X Video Downloader

为 X（Twitter）打造的视频 / GIF 下载扩展：自动识别当前推文、选择清晰度、后台下载并实时显示进度。

支持 **Chrome / Edge（Chromium 121+）** 与 **Firefox 140+**，同一份代码、同一个安装包，Manifest V3。

![弹窗预览（浅色）](docs/preview.png)

## v2.1.1 更新

- 插件作者署名统一为 **hypokinoko**，扩展 ID 改为 `x-video-downloader@hypokinoko.github.io`（AMO 重新提交审核）。
- `npm run sign:firefox` 会将签名包整理为固定文件名 `build/signed/x-video-downloader-signed-{版本号}.xpi`，并清理旧的签名产物。

## v2.1.0 升级亮点

- **平面化视觉**：去除渐变与投影，改用纯色块、1px 描边与更轻的圆角；进度条、按钮、卡片、开关全部平面化，浅色 / 深色主题同步调整。
- **解析过程可视化**：粘贴链接并回车后，不再只有骨架屏——显示「识别链接 → 解析推文 → 准备选项」三步进度、当前解析源（含切换备用源提示）、已用时间和「取消解析」按钮；继续输入新链接按回车会立即切换解析目标。
- **解析兜底**：
  - 三个解析源（fxtwitter → syndication → vxtwitter）自动依次兜底，界面实时显示正在尝试的源与回退原因；
  - 支持直接粘贴 `video.twimg.com` 视频直链（如从「复制视频直链」得到的地址），跳过解析服务直接进入下载预览；
  - 解析失败时提供「打开原链接」入口。
- **最近下载展示上限**：弹窗最多展示最近 **5** 条并显示「显示 5 / 共 N 条」，本地最多保留 30 条；失败 / 取消可一键重试。
- **细节优化**：`Esc` 可取消解析或清空输入，加载中输入新链接可直接回车重新解析，解析过程不会打断已在进行中的下载。

## v2.0.0 升级亮点

- **后台下载**：改用浏览器原生 `downloads` 下载管理器，关闭弹窗 / 弹层不会中断，支持断点续传、取消、系统保存对话框；工具栏角标实时显示进度百分比，完成显示 ✓。
- **全新 UI/UX**：重做弹窗与设置页，明暗双主题（跟随系统 / 浅色 / 深色），骨架屏、微动效、清晰的状态反馈。
- **更聪明的解析**：
  - 打开 X 推文页时自动识别并解析当前推文；
  - 支持 `x.com` / `twitter.com` / `mobile.twitter.com` / `t.co` 短链 / 分享文本 / 纯推文 ID；
  - 三个解析源自动回退：fxtwitter → X syndication → vxtwitter；
  - 支持一条推文里的多个视频 / GIF 切换，显示作者、头像、正文、时长；
  - 清晰度卡片展示预估体积，一键复制视频直链。
- **右键菜单**：在 X 推文链接上右键「下载此链接中的 X 视频」，或在推文页右键「下载当前页面的 X 视频」，按默认清晰度直接下载。
- **下载记录**：保留最近 30 条记录，可查看状态、打开所在文件夹、失败/取消后一键重试。
- **可配置**：默认清晰度、文件名格式（作者_推文_清晰度 / 推文_清晰度 / 时间戳）、保存子文件夹、下载前询问位置、自动识别、主题。
- **双浏览器兼容**：同一份 MV3 包同时声明 Chrome 的 `service_worker` 与 Firefox 的 `scripts`；自动检测缺失的站点权限并引导一键授权。

## 目录结构

```
manifest.json                 MV3 清单（Chrome + Firefox 通用）
src/
  background.js               后台：下载管理、角标、右键菜单、历史、消息接口
  lib/
    browser.js                浏览器 API 兼容层与站点权限清单
    tweet.js                  链接解析 + 三解析源 + 清晰度归一化
    format.js                 字节/时长格式化、文件名生成、错误码翻译
    settings.js               设置读写、主题应用
    history.js                下载记录存取
    tooltip.js                统一的 data-tip 悬停提示气泡
  popup/                      弹窗页面（popup.html / css / js / meter.js）
  options/                    设置页
  styles/theme.css            共享设计变量（统一 4px 圆角）与基础组件
  assets/icon{16,32,48,128}.png
scripts/                      构建与发布脚本
  make_icons.py               纯标准库生成图标
  package.py                  打包 build/（unpacked + .xpi + Chrome .zip）
  sign.mjs                    读取 .env 中的 AMO 凭据并签名（unlisted）
tests/                        测试
  test.mjs                    Node 单元测试
  e2e-chrome.mjs              Chrome 真实加载扩展的端到端测试
  e2e-firefox.mjs             Firefox（Marionette）端到端测试
docs/preview.png              README 预览图
build/                        构建产物（已 gitignore，由 npm run build 生成）
  unpacked/                   可直接加载的已解压扩展目录
  x-video-downloader.xpi      Firefox 安装包
  x-video-downloader-chrome.zip Chrome 分发压缩包
  signed/                     AMO 签名产物（npm run sign:firefox 生成）
  screenshots/                E2E 测试自动生成的界面截图
.env                          AMO API 凭据（已 gitignore，参考 .env.example）
```

## 安装

> 安装前建议先关闭并重新打开浏览器，确保旧的 v1 版本已被替换（同名扩展会直接升级）。

### Chrome / Edge（Chromium 121+）

1. 地址栏打开 `chrome://extensions`（Edge 为 `edge://extensions`）。
2. 打开右上角（Edge 在左下角）的 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择 `build/unpacked` 文件夹（先运行 `npm run build` 生成；也可以直接选项目根目录，根目录同样有 `manifest.json`）。
4. 建议在扩展卡片上点击 🧩 图标，把 **X Video Downloader** 固定到工具栏。
5. 如果之前装过 v1：先在扩展页移除旧版，再加载新版。

`build/x-video-downloader-chrome.zip` 用于备份 / 分发：解压后再按上面步骤加载解压目录（Chrome 不允许直接拖入未打包目录的 zip 安装）。

### Firefox 140+

Firefox 正式版（标准版）在编译期就写死了「必须签名」校验，**`about:config` 里的 `xpinstall.signatures.required` 在正式版中不生效**——即使改成 `false`，从文件安装未签名 `.xpi` 依然会被拦截。该开关只在 Developer Edition / Nightly / 非品牌构建中有效。想要**重启后依然保留**，请二选一：

**方式 A：Firefox Developer Edition / Nightly（无需签名）**

1. 安装 [Firefox Developer Edition](https://www.mozilla.org/firefox/developer/) 或 Nightly。
2. 地址栏打开 `about:config`，搜索 `xpinstall.signatures.required`，双击设为 `false`。
3. 打开 `about:addons` → 右上角齿轮 → **从文件安装附加组件…** → 选择 `build/x-video-downloader.xpi`（未签名包，仅 Developer Edition / Nightly 可装；正式版请看方式 B）。
4. 安装后扩展、设置和下载记录都会持久保留，重启浏览器无需重新加载。

**方式 B：继续使用现有 Firefox 正式版（需 Mozilla 签名）**

正式版无法绕过签名校验，需要把扩展上传到 addons.mozilla.org 做一次 **unlisted（自己分发）** 签名：

1. 在项目根目录运行 `npm run build` 生成 `build/unpacked`（签名脚本使用的是这个目录，不是 `.xpi`）。
2. 登录 [addons.mozilla.org 开发者中心](https://addons.mozilla.org/developers/) 创建 API 凭证（见 [API 密钥页](https://addons.mozilla.org/developers/addon/api/key/)），把 API Key / Secret 写入项目根目录的 `.env`（参考 `.env.example`，该文件已在 `.gitignore` 中，不会提交到 Git）：

```dotenv
WEB_EXT_API_KEY=user:xxxxxxxx:xxx
WEB_EXT_API_SECRET=xxxxxxxxxxxxxxxx
```

3. 运行签名脚本（会自动读取 `.env`）：

```bash
npm run sign:firefox
```

4. 签名包输出为 `build/signed/x-video-downloader-signed-{版本号}.xpi`（当前为 `x-video-downloader-signed-2.1.1.xpi`），在 `about:addons` → 右上角齿轮 →「从文件安装附加组件…」选择**它**即可。
   - 注意：`build/x-video-downloader.xpi` 是未签名包，正式版安装会被拦截；签名包只认 `build/signed/` 里的那个文件。
5. 之后重启浏览器会一直保留，设置也随扩展持久保存；以后改代码后需递增 `manifest.json` 的 `version` 再签一次，用新的签名包覆盖安装。

> 临时载入（`about:debugging` → 临时载入附加组件）仅适合开发调试，重启浏览器后会被移除。

**Firefox 权限提示**：Firefox 的站点权限可以在扩展管理中随时撤销。如果弹窗顶部出现「需要站点访问权限」提示，点击 **授权** 即可（或在 `about:addons` → 扩展 → 权限 中开启）。

## 使用说明

| 操作 | 说明 |
| --- | --- |
| 打开弹窗 | 点击工具栏图标，或按 `Alt+Shift+X`（可在浏览器扩展快捷键页修改） |
| 自动识别 | 在 X 推文详情页打开弹窗，会自动填入链接并解析（可在设置中关闭） |
| 手动解析 | 粘贴 `x.com/…/status/…`、`twitter.com/…`、`t.co/…` 或纯数字推文 ID，按回车或点「解析」；加载中会显示分步进度、当前解析源与已用时间 |
| 解析兜底 | 三个解析源自动依次回退；也可直接粘贴 `video.twimg.com/…mp4` 视频直链跳过解析；解析失败可点「打开原链接」 |
| 取消解析 | 解析中点击「取消解析」或按 `Esc`；此时继续输入新链接按回车会立即改解析新链接 |
| 选择清晰度 | 每个清晰度卡片显示分辨率与预估体积，默认按设置里的清晰度上限选中 |
| 下载 | 点「下载 720p · ≈ 3.0 MB」。下载在后台进行，关闭弹窗不会中断；工具栏角标显示进度，完成后显示 ✓ |
| 取消 | 下载中点击进度卡片右上角 ✕，或再打开弹窗查看/取消进行中的下载 |
| 完成 | 完成后可点「打开所在文件夹」，直接定位到刚下载的文件 |
| 复制直链 | 点击下载按钮右侧的复制图标，复制 `video.twimg.com` 视频直链 |
| 多视频推文 | 预览卡片顶部出现「视频 1 / 视频 2」标签可切换 |
| 右键菜单 | 在 X 推文链接上右键「下载此链接中的 X 视频」；在推文页右键「下载当前页面的 X 视频」 |
| 最近下载 | 弹窗底部最多展示最近 5 条记录（本地最多保留 30 条，超出时显示「显示 5 / 共 N 条」）；已完成的点文件夹图标定位文件，失败/取消的点重试图标重新下载 |
| 设置 | 弹窗右上角齿轮，或页脚「更改」 |

### 设置项

- **默认清晰度**：最佳 / 1080p / 720p / 480p / 360p。解析后默认选中不高于该上限的最高画质；若全部高于上限则选最低档。
- **文件名格式**：
  - `作者_推文_清晰度`：`kogurugamesbrog_2132398527112491358_720p.mp4`（默认）
  - `推文_清晰度`：`x_2132398527112491358_720p.mp4`
  - `时间戳`：`x-video_261217193045_720p.mp4`
  - 一条推文含多个视频时自动追加 `_1` / `_2`。
- **保存子文件夹**：相对于浏览器默认下载目录，支持多级（如 `videos/x`），默认 `x-downloads`。
  > 浏览器扩展的 `downloads` 接口禁止写入下载目录之外的绝对路径（系统会拒绝 `C:\...` 这类绝对路径）。如需保存到任意系统目录，请开启下方的「下载前询问保存位置」，在系统对话框中临时指定。
- **自动识别当前推文**：默认开启。
- **下载前询问保存位置**：默认关闭；开启后每次下载弹出系统保存对话框，可临时指定任意目录。
- **主题**：跟随系统 / 浅色 / 深色。

所有设置与下载记录保存在浏览器本地存储（`storage.local`），重启浏览器或重新打开弹窗后仍会保留；下载记录本地最多保留 30 条、弹窗展示最近 5 条，只存在本机。

## 常见问题

- **解析失败 / 封面不显示**：解析接口（`api.fxtwitter.com`、`api.vxtwitter.com`、`cdn.syndication.twimg.com`）与视频 CDN（`video.twimg.com`、`pbs.twimg.com`）在部分网络环境下需要代理。请确保浏览器代理能访问这些域名后重试。
- **提示「推文不存在、受保护或已被删除」**：推文被删除、账号受保护，或链接里的 ID 有误；仅支持公开账号的推文。
- **提示「这条推文里没有可下载的视频」**：该推文不含视频 / GIF（纯图片、纯文字或纯直播）。
- **Firefox 弹窗提示需要授权**：见上文「Firefox 权限提示」。
- **旧版 v1 的「选择任意文件夹」去哪了**：v1 在弹窗内直接 fetch 视频到内存，关闭弹窗会中断，且 Firefox 不支持该目录 API。v2 改用浏览器原生下载管理器，默认保存到「下载/x-downloads」，需要临时指定位置时在设置中开启「下载前询问保存位置」。
- **文件名被自动加了 (1)**：目标目录已有同名文件时，浏览器会自动重命名（`uniquify`），不会覆盖旧文件。
- **为什么下载要用后台**：Chrome 的 MV3 Service Worker 与 Firefox 的事件页都能在弹窗关闭后继续接收下载事件并更新角标，保证长视频下载不中断。

## 开发与测试

需要 Node 22+、Python 3.10+（仅打包与图标脚本用到，无第三方依赖）。

```bash
npm test                      # 单元测试（解析、兜底、进度事件、文件名、设置、错误映射等 22 项）
npm run build                 # 重新生成图标 + build/（unpacked、.xpi、Chrome zip）
npm run lint:firefox          # 用 web-ext 校验 Firefox 兼容性（0 error）
npm run sign:firefox          # 读取 .env 中的 AMO 凭据，输出 build/signed/x-video-downloader-signed-{版本号}.xpi
npm run e2e:chrome            # Chrome 真实加载扩展的端到端测试（31 项）
npm run e2e:firefox           # Firefox（Marionette）临时安装 xpi 的端到端测试（17 项）
npm run e2e                   # 依次运行两端 E2E
E2E_PROXY=http://127.0.0.1:7897 npm run e2e   # 网络需要代理时指定
```

- **Chrome E2E**（`tests/e2e-chrome.mjs`）：启动无头 Chrome（`--enable-unsafe-extension-debugging` + CDP `Extensions.loadUnpacked` 加载 `build/unpacked`），真实解析推文、下载 720p 到临时目录并校验 MP4、取消下载、错误提示、设置页、明暗主题与后台角标；需要 Chrome 136+。
- **Firefox E2E**（`tests/e2e-firefox.mjs`）：启动无头 Firefox 并通过 Marionette 临时安装 `build/x-video-downloader.xpi`（需要 `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`，脚本已设置），真实解析、下载、校验落盘文件与角标、设置页与主题；需要 Firefox 140+。
- **打包占用兜底**：若 `build/x-video-downloader.xpi` 正被 Firefox 占用（例如通过 `about:debugging` 临时载入了旧安装包），`npm run build` 会自动改写为 `build/x-video-downloader-v{版本号}.xpi` 并照常输出其余产物；先在 `about:debugging` 中移除旧临时组件或关闭 Firefox 后再构建即可恢复原文件名（残留的带版本号文件会在下次构建时自动清理）。
- 两个脚本都会把界面截图输出到 `build/screenshots/`，直接查看即可核对 UI。测试下载均写入系统临时目录，不会污染真实下载文件夹。

## 权限说明

| 权限 | 用途 |
| --- | --- |
| `storage` | 保存设置与最近下载记录（仅本机） |
| `downloads` | 调用浏览器下载管理器下载视频、查询进度、取消、定位文件 |
| `contextMenus` | 右键菜单快捷下载 |
| `activeTab` | 打开弹窗时读取当前标签页 URL，自动识别推文 |
| `clipboardRead` | 点击粘贴按钮时读取剪贴板中的推文链接 |
| `host_permissions` | 仅访问 `x.com` / `twitter.com` / `t.co` 与解析接口、`video.twimg.com`、`pbs.twimg.com` |

扩展不收集、不上传任何数据；推文信息仅发送给上述公开解析接口，视频由浏览器直接从视频 CDN 下载。
