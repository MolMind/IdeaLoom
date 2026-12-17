<div align="center">
  <img src="assets/IdeaLoom-1024.png" width="88" alt="IdeaLoom">
  <h1>IdeaLoom · 思织图谱</h1>
  <p><strong>把 AI 对话中的决定、理由和未解决的问题，整理成 Mac 上的一张图。</strong></p>
  <p><a href="README.en.md">English</a> · <a href="#快速开始">快速开始</a> · <a href="#连接客户端">连接客户端</a> · <a href="#数据与隐私">数据与隐私</a> · <a href="LICENSE">MIT</a></p>
  <p>macOS 13+ · Apple Silicon 和 Intel · Swift / AppKit / SwiftUI</p>
</div>

![蓝杉展览示例。主线决定周六试行分时预约，另一条分支保留增设检票通道的讨论。](assets/canvas.png)

> 上周为什么决定分时入场？多开一个检票通道的方案，后来怎么样了？

IdeaLoom 把同一个问题下的讨论放进一个主题。沿紫色主线可以看到已经做出的决定，分支保留备选方案和依据。选中「周六先试行分时预约」，就能读到每小时开放一个时段、保留两个现场名额的细节，以及下一步要验证的排队时间。

## 快速开始

需要 macOS 13 或更高版本、包含 Swift 和 macOS SDK 的 Xcode 或 Command Line Tools，以及 **Node.js 24+ 和 npm**。第一次构建会为两种 CPU 架构编译应用与连接助手。

```sh
git clone https://github.com/MolMind/IdeaLoom.git
cd IdeaLoom
npm ci
npm run build:native
open native/release/IdeaLoom.app
```

首次打开空库即可试用虚构的「蓝杉展览」示例。无需登录、接入客户端或启动网站。构建还会生成 `native/release/IdeaLoom-macOS-preview.zip`。默认采用本机临时签名，未经过 Apple 公证。

| 操作 | 方法 |
| --- | --- |
| 找到一段讨论 | 按 `⌘K` 搜索主题、卡片标题和正文。使用 `⌥⌘K` 从其他应用唤起搜索。 |
| 理清一条分支 | 点击卡片查看直接关联，展开顶部标题阅读正文。点击空白处返回全图。 |
| 整理画布 | 拖动卡片，捏合缩放。右下角的「自动排布」会重置当前主题的手动位置，按关系排列分支，让连线绕开卡片。 |
| 以后再看 | 在主题侧栏置顶或归档。关闭窗口后可以从菜单栏重新打开。 |

<details>
<summary>查看聚焦后的卡片和原始决定</summary>

![选中分时预约后，保留相关卡片和下一步，淡化其他分支。](assets/decision.png)

</details>

## 连接客户端

点击画布左下角的连接入口，选择正在使用的客户端，检查插件来源与权限，再按宿主提示授权。以下指南随源码提供，接入时无需先访问官网。

| 客户端 | 首次接入要点 |
| --- | --- |
| [Codex](integrations/guides/harness-codex.txt) | 在设置的「钩子」中审查并启用 IdeaLoom 的 `UserPromptSubmit` 和 `Stop`。 |
| [Claude Code](integrations/guides/harness-claude-code.txt) | 确认登录和用户级 Hook，保留已有配置。 |
| [DeepSeek Harness](integrations/guides/harness-deepseek.txt) | 核对宿主兼容版本，在原生插件管理器确认安装并启用。 |
| [Grok Build / Cursor](integrations/guides/harness-grok-build.txt) | 桌面端重新加载窗口。终端版按专属指南配置，同一时间只启用一端。 |

**验证一次真实对话。** 安装后新开会话，讨论一个有具体约束的问题，例如「周六先试行分时预约，入口太窄，暂缓加检票通道。目标是排队少于十分钟。」回到「用量与连接」查看处理回执，再确认主题是否更新。授权通过只说明客户端已允许插件运行。重复的结论可能不会产生新卡片。各宿主的实测范围见[验证记录](integrations/guides/harness-verification.txt)。

**整理已有会话。** 在原会话中发送下面的请求。能整理的范围取决于该会话当前可见的上下文。

```text
把这段对话整理到 IdeaLoom。只使用当前会话可见的内容，区分我已确认的决定和你的建议。
保留决定的依据、暂缓的方案及原因、还需要验证的问题。不要扫描其他会话或写入密钥。
```

## 数据与隐私

- 适配器默认将主题快照写入 `~/IdeaLoom/`，采集状态和本机数据库保存在 `~/.idealoom/`。App 的布局、示例及旧版记录保存在 `~/Library/Application Support/IdeaLoom/`。请勿公开这些目录。
- 画布在本机读取和排布。自动整理会调用已连接客户端的模型，可能向其模型服务发送上下文并产生用量。请先检查相应客户端的数据政策。
- 自动整理从接入后的新对话开始。暂停刷新或退出 App 后，宿主插件仍可能运行。要停止整理，请断开连接或在宿主中停用对应插件与 Hook。

## 开发与贡献

| 目录 | 维护内容 |
| --- | --- |
| [native/](native/) | 原生窗口、主题、搜索、排布、绕线和本机存储 |
| [connect/](connect/) | 随 App 打包的 macOS 连接助手 |
| [integrations/](integrations/) · [src/](src/) | 客户端适配器、会话整理、主题发布、回执和本机服务 |
| [resources/](resources/) · [public/snapshot.js](public/snapshot.js) | 图标、双语资源、阅读规则和插件共用的快照格式 |
| [scripts/](scripts/) · [test/](test/) | 构建、校验、示例数据和回归测试 |

```sh
npm test
npm run test:native
```

原生自测需要已登录的 macOS 图形会话，使用隔离示例数据。修改排布时请补充多分支、回环或长标题的测试，涉及界面时请使用虚构数据截图。

[官网](https://molmind.cn/ideaLoom/)和[接入文档](https://molmind.cn/ideaLoom/docs?lang=zh)由独立的 `IdeaLoom-web` 仓库维护，构建本应用无需访问该仓库。独立构建保留连接助手使用的本机服务，图谱在原生 App 中打开。维护者如需随插件提供完整旧版浏览器画布，可在 Web 仓库运行 `npm run build`，然后在本仓库运行 `IDEALOOM_VIEWER_DIR=../IdeaLoom-web/dist npm run build:native`。

## 许可

IdeaLoom 源码使用 [MIT 许可证](LICENSE)。[Tabler 图标](resources/tabler-icons.svg)保留原作者的 MIT 声明。各客户端名称和标志归各自权利人所有。
