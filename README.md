# zcode-suite — ZCode 桌面版统一插件

**model-hub(模型拉取)+ zcode+(提示词增强)+ 会话回退/分支,整合为一个插件:一键安装、一次备份、一个自愈触发器。**

把 `zcode-model-hub`(为 ZCode 桌面版拉取自定义供应商模型列表)、
`zcode+ 提示词增强`(输入框旁 ✨ 一键改写提示词)与
`会话回退 / 分支`(输入框工具条历史按钮:对任意历史轮次回退、或用新模型从检查点分叉)整合成单个脚本插件。
三套功能共享同一套手术式 asar 引擎、同一条官方备份链、同一个更新自愈
触发器;注入互不干扰的 `modelhub:*` / `zcodeplus:*` / `sessionrewind:*` 命名空间。

```
一键安装 = 注入「⚡️ 拉取模型」+ ✨ 提示词增强 + 🕘 会话回退(同一份 app.asar,一次原子替换)
         + 覆盖内置模型智能配置规则(revision 固定为 9999,每次安装重新检查)
         + 部署用户空间技能(更新免疫的 CLI 层)
         + 注册自动修复触发器(ZCode 更新后自动重装)
```

## 目录结构

```
zcode-suite/
├── package.json                  # 包定义（zcode-suite，bin 入口）
├── README.md                     # 本文件
├── bin/
│   └── zcode-suite.mjs           # 统一 CLI：install/restore/remove/status/
│                                 #   doctor/ensure/sync/watch/unwatch
├── src/
│   ├── core/                     # ★ 三特性共享的底层（去重核心）
│   │   ├── platform.mjs          #   ZCode 发现/进程检测/路径（唯一来源）
│   │   ├── surgical-asar.mjs     #   手术式 asar 读写（数据区逐字节保留）
│   │   ├── verify.mjs            #   哈希/原子写/重包校验
│   │   ├── manifest.mjs          #   统一 manifest + 单一备份链 + 旧版迁移
│   │   └── features.mjs          #   特性注册表（哨兵/载荷/命名空间清单）
│   ├── features/                 # ★ 三特性的注入载荷（互不重叠的命名空间）
│   │   ├── payloads.mjs          #   载荷解析（源码树 / 内嵌双通道）
│   │   ├── payloads.embedded.mjs #   内嵌桩（单文件构建预留，保持为空）
│   │   ├── modelhub/             #   main-handlers.js + preload-bridge.cjs
│   │   │   └── ui/zcode-model-hub.js
│   │   ├── zcodeplus/            #   main-handlers.js + preload-bridge.cjs
│   │   │   ├── inject.js         #     CDP 版注入源（安装时适配为 asar 载荷）
│   │   │   └── adapt.mjs         #     锚点适配器（锚点不匹配即硬失败）
│   │   └── sessionrewind/        #   会话回退/分支:main-handlers.js + preload-bridge.cjs
│   │       └── ui/zcode-session-rewind.js  # 历史面板:列轮次 / 回退 / 分叉
│   ├── patch/
│   │   ├── discover-targets.mjs  #   asar 内目标发现（按路径形态，歧义即失败）
│   │   ├── builtin-model-rules.mjs #  最新模型规则、revision 9999 与缓存迁移
│   │   ├── session-rewind-runtime.mjs #  回退运行时兼容补丁
│   │   └── apply.mjs             #   统一 install/restore/remove/inspect
│   ├── repair/
│   │   ├── ensure.mjs            #   自愈状态机（一次 ensure 恢复全部特性）
│   │   └── triggers.mjs          #   macOS LaunchAgent / Win 计划任务 /
│   │                             #   Linux systemd path（+ 旧触发器清理）
│   ├── config.mjs                #   provider_config.json 读写与合并（层1）
│   ├── providers/index.mjs       #   OpenAI/Anthropic/Gemini 三方言拉取（层1）
│   ├── deploy-skill.mjs          #   部署技能/命令到 ~/.zcode/
│   └── templates/                #   技能与命令模板（旧仓库缺失，本次补齐）
├── scripts/
│   ├── install.sh / install.ps1  # 一键安装包装（Node 环境自检）
│   ├── uninstall.sh / uninstall.ps1
│   ├── check-syntax.mjs          # 全模块 + 载荷语法门禁
│   ├── verify-smart-config.mjs   # 智能配置三层一致性验证
│   └── build.mjs                 # 构建单文件 dist/zcode-suite.mjs
├── test/                         # 夹具测试（合成 asar，不碰真实安装）
└── dist/
    └── zcode-suite.mjs           # 构建产物：单文件自解压安装器
```

## 安装

前置条件：ZCode 桌面版；Node.js ≥ 18（零第三方依赖）。

方式一（源码目录）：

```bash
./scripts/install.sh                        # macOS / Linux
powershell -File scripts\install.ps1        # Windows
# 安装时可选设置某供应商请求头（也支持 --header 多次自定义）
./scripts/install.sh --provider my-provider --header-preset codex
powershell -File scripts\install.ps1 -Provider my-provider -HeaderPreset claude-code
# 等价：node bin/zcode-suite.mjs install
# 直接调用 CLI 时也可传：install --provider my-provider --header-preset codex
```

方式二（单文件产物，构建后拷走即可用）：

```bash
node dist/zcode-suite.mjs install
```

单文件运行时把内嵌文件树解压到 `~/.zcode/zcode-suite/app`（可用
`ZCODE_SUITE_APP_DIR` 改址），之后以原参数调用统一 CLI——产物即一个
可直接安装的脚本插件。

安装过程会：一次解析基线并备份官方 app.asar（仅此一份）→ 一次手术式
重打包写入全部特性 → 覆盖内置模型智能配置及已有套件缓存（revision = 9999）→ 部署技能/命令 → 注册自愈触发器。**完成后完全退出并
重启 ZCode**:模型编辑页「添加模型」旁出现「⚡️ 拉取模型」与「🧩 请求头」,输入框旁出现 ✨ 提示词增强,
输入框工具条出现 🕘(会话回退);供应商列表页顶部不显示这些按钮。

可选:

```bash
node bin/zcode-suite.mjs install --only zcodeplus     # 只装一个特性(保留已在位的其他特性)
node bin/zcode-suite.mjs install --only sessionrewind # 单独补装会话回退
node bin/zcode-suite.mjs remove --only modelhub       # 卸载单个特性,保留其他
node bin/zcode-suite.mjs restore                      # 还原官方原版(全部特性一并移除)
node bin/zcode-suite.mjs sync --list                  # 纯 CLI 拉模型(不碰 app.asar)
node bin/zcode-suite.mjs status / doctor              # 状态与体检
```

## 模型智能配置（revision 9999）

源码 CLI、Windows/Unix 一键安装脚本以及 `dist/zcode-suite.mjs install` 都在每次安装时检查并更新 `resources/config/provider/zcode-builtin.json`，即使 app.asar 已安装且无需重打包，也会重写缺失或过期的套件规则，并将数值字段 `revision` 精确固定为 **9999**。官方模型目录、供应商配置和无关规则保留；套件规则统一放在列表末尾以保证覆盖生效。

2026-12-16 的规则补齐了 GPT-6 Astra、GPT-6.1 Sol、Claude Haiku 5.5、MiniMax M4/M3.1 Flash、Qwen3.8 Omni Flash、GLM-5.4、DeepSeek V4.1 Flash 的已确认参数。Sol/Astra 使用 low/medium/high/xhigh/max，不开放 `none`；GPT 规则不写 thinking map。来源链接随规则保存在源码注释中，Gemini/Qwen4/Grok Fast 的旧规则作为兼容规则保留，不代表当前供应商一定提供这些模型。

为迁移旧版 `999999`，安装还会更新当前应用版本的已有运行时缓存，以及其他版本带有套件 pin 的缓存，位置为 `~/.zcode/v2/runtime/provider/<platform>/<appVersion>/<endpoint>/zcode-builtin.json`。自愈检查独立检查该 JSON，因此应用仅还原配置文件、asar 不变时也能补回。运行中延迟写入；`--check-only` 和 `--dry-run` 不修改配置。更改会在完全退出并重启 ZCode 后加载。

```bash
node bin/zcode-suite.mjs model-rules --dry-run
node bin/zcode-suite.mjs model-rules --resources /path/to/ZCode/resources
node bin/zcode-suite.mjs model-rules --remove
```

每个更改文件写入前保存 `.model-rules.bak`，原始 revision 和被覆盖的官方规则按文件保存在套件 state 中；`restore` 或 `model-rules --remove` 会恢复这些值，保留之后新增的无关规则。`9999` 会优先于更低 revision 的官方远端更新；要恢复官方规则更新，先移除套件智能配置。

## 会话回退 / 分支(🕘)

输入框工具条的历史(时钟)按钮在**当前会话窗口内**弹出确认面板,按会话库中的真实用户轮次
列出历史(**最新的排在最上面**),可对**任意一轮**执行回退,或从工作区检查点分叉出新会话。
被之前回退移出分支的轮次收进「已隐藏」子面板(只读),不会混进主列表。
点「回退到此轮之前」后面板内二次确认,**确认后自动发送**对应斜杠命令,
并检查运行时已提交新分支、所选轮次已隐藏后才提示回退成功;仅发送命令不会算作成功。
回退确认里还带一个默认勾选的「**同时清除会话里已显示的『模型已切换』标记**」——

**关于「模型已切换」标记(⇄ 分隔线)**:它们由运行时写入会话历史,记录形式是
`semantics.kind = "timeline_event"` 的消息 + `timelineType = "model_change"` 的 part。
回退**不会**带走它们(运行时的回退只把"目标之前"的消息留在保留区,这些标记就在保留区里),
运行时也没有删除单条历史的命令,外部直接写会话库又会被运行时内存态覆盖。
因此本特性做的是**界面清除**:回退确认时记下当前显示的标记(文字特征,按会话存在 localStorage),
回退确认成功后隐藏这些行;之后的重渲染、刷新、重启都会持续隐藏,同一会话新产生的切换标记不受影响。
面板底部显示「已清除 N 个模型切换标记」并可**一键恢复**(会话库记录始终保留,不做任何改写)。

**为什么可以"回退后换新模型继续"**:ZCode 的模型选择是**按会话**存储的一条
`session_entry`(`runtime/model_selection`),回退只截断对话时间线,不改动模型选择;
回退后在下拉框切到任意模型、直接发送新消息即可。

**实现方式(关键)**:ZCode 桌面版的对话时间线与持久化由**独立的 agent 运行时子进程**
(`resources/glm/zcode.cjs`)持有,它内置两个斜杠命令,走普通输入路径在运行时内执行,
且不受 UI "仅允许最新一轮可编辑"闸门限制:

| 命令 | 作用 |
|---|---|
| `/rewind cascade conversation <messageId>` | 把会话回退到该用户消息**之前**(工作区文件不改动) |
| `/fork` / `/rewind fork [checkpointId]` | 从工作区检查点分叉出新会话 |

因此本特性**不直接改写 `session.revert`**(运行时在内存中持有会话,外部写库会被覆盖),
而是:① 以**只读**连接打开 `~/.zcode/cli/db/db.sqlite`,给面板列出可回退轮次;
② 用主进程的**受信输入**通道把对应斜杠命令写进输入框并触发发送;**所有持久化仍由运行时自己完成**。
新版 V4 输入协议会把内容标为已解析的普通文本,跳过内置回退解析。安装时会对运行时补充兼容处理,
只恢复插件使用的 `/rewind cascade conversation msg_...` 与 `/fork` 两种控制命令;
卸载回退特性或还原时移除该处理,保留运行时的其他改动。
分支可见性按运行时的 `selectActiveConversationBranch` 语义计算
(`keptMessageIDs` ∪ `branchCutAfterMessageID` 之后的新消息),回退后新发的轮次不会被误标为隐藏。

> 兼容性:主进程只读会话库依赖 Electron 内置的 `node:sqlite`(ZCode 运行时自身即用它)。
> 若某版本不可用,面板会明确报错,可改用更新的离线脚本
> `node scripts/session-rewind.mjs list|inspect|rewind|clear`(需完全退出 ZCode)。

## 整合解决的三类问题

### 1) 资源去重与共享

| 旧做法（两个独立插件） | 统一后 |
|---|---|
| 两份 asar 手术引擎/校验/原子写（zcode+ 直接 import 对方的） | `src/core/` 一份 |
| 两份 ZCode 发现/进程检测，`zcodeProviderConfigPath` 定义两次 | `src/core/platform.mjs` 唯一来源 |
| 两份 manifest + 两份 `backups/<hash>/app.asar` 冷备份 | 一条备份链；`ensureBackup` 按哈希去重，**整个安装过程仅备份一次** |
| 两次 asar 重打包、两次原子替换、两次读回校验 | 同一 patchMap 一次重打包、一次替换、一次校验 |
| 两个 sentinel 探测/异补丁检测实现 | `features.mjs` 注册表 + `discover-targets` 按特性探测 |
| 触发器只护 model-hub，zcode+ 更新后要手动重跑 | 一个触发器 `ensure` 同时恢复全部特性 |
| `templates/` 缺失导致默认 install 崩溃（存量缺陷） | 模板补齐于 `src/templates/` |

### 2) 兼容性处理（冲突与命名空间）

三特性载荷互不重叠，整合时逐项审计并固定为注册表约束：

| 层 | model-hub | zcode+ | 冲突 |
|---|---|---|---|
| main 守卫 / IPC | `__ZCODE_MODEL_HUB_V1_MAIN__`，`modelhub:*`（7 通道） | `__ZCODE_PLUS_V1_MAIN__`，`zcodeplus:request` | 无 |
| preload 暴露 | `window.zcodeModelHub` | `window.zcodePlus` | 无 |
| 渲染层脚本 | `zcode-model-hub.js` | `zcode-plus.js`（独立 asar 条目） | 无 |
| UI 状态 | `window.__ZCODE_MODEL_HUB_V1_UI__` | `__zcodePlusEnhanceRuntime` + `wb-enhance-*` DOM 前缀 | 无 |
| localStorage | 无键 | `zcodePlusEnhance.settings.v1` | 无 |
| 状态目录 | `~/.zcode/model-hub/` | `~/.zcode/zcode-plus/` | **统一为 `~/.zcode/zcode-suite/`** |
| 文件同名 | `main-handlers.js` / `preload-bridge.cjs` 同名同语义不同物 | 同左 | **分目录 `src/features/<id>/`** |
| 临时文件名 | `*.model-hub-tmp` / `app.asar.model-hub-new` | `*.zcode-plus-tmp` | 统一 `*.zcode-suite-tmp` / `app.asar.zcode-suite-new` |

修复的交叉干扰：旧方案里「model-hub restore 会还原到 zcode+-已注入态、
zcode+ restore 会抹掉 model-hub」——现在 restore 语义唯一（回到基线，
通常即官方原版），单特性卸载用 `remove --only`；两个旧状态目录、旧触发器
（`ZCodeModelHubRepair` / `com.zcode-model-hub.repair` /
`zcode-model-hub-repair.*`）在迁移与注册时自动清理或接管。

### 3) 从旧插件升级（自动迁移）

直接对已装旧插件的机器执行一次 `install` 即可：

| 旧状态 | 统一安装的行为 |
|---|---|
| 装过 model-hub（有 manifest + 备份） | 取两方中 **installedAt 更早** 的备份作为基线（那才是真官方版），并入统一备份链；两个特性一次重装 |
| 装过 zcode+（同上） | 同上 |
| 两个都装过 | 早者为准，备份去重后仍只有一份 |
| 哨兵在位但 manifest 丢失 | 采用当前 asar 为基线（`baseline.clean=false`），只补缺失特性，绝不重复追加；此时 `restore` 回到的是该基线（其中的旧注入保留），`remove --only` 会被拒绝并提示先取得干净原版 |
| 旧墓碑状态 `~/.zcode/model-hub/state.json` | install 时并入 `~/.zcode/zcode-suite/state.json`；**只在安装流程迁移**——读配置永不回读旧目录，避免已删模型复活 |
| 旧触发器 | 注册统一触发器时删除 |

旧目录迁移后保留原样（不删除），确认无虞后可手动清理
`~/.zcode/model-hub/` 与 `~/.zcode/zcode-plus/`。

## 构建

```bash
node scripts/build.mjs        # 产出 dist/zcode-suite.mjs（单文件自解压安装器）
node scripts/check-syntax.mjs # 全模块 + 载荷语法门禁
node --test test/             # 合成 asar 夹具、模型规则、请求头、回退及自愈回归
node scripts/verify-smart-config.mjs   # 智能配置 CLI/渲染层/主进程三层一致性
```

build.mjs 自带三重门禁：产物语法检查、`--version` 冒烟、临时目录解压 +
CLI 链路冒烟；产物哈希打印在构建输出末尾。

## 命令速查

| 命令 | 作用 |
|---|---|
| `install [--only id] [--no-watch] [--no-skill] [--force-close] [--resources dir]` | 一键安装（默认全部特性 + 技能 + 触发器） |
| `restore [--force]` | 还原基线（通常即官方原版） |
| `remove --only <modelhub\|zcodeplus\|sessionrewind>` | 卸载单特性,保留其他 |
| `status [--json]` | 三层状态（CLI 层 / 各特性注入态 / 触发器） |
| `doctor` | 只读体检，异常时生成 `doctor-report.json` |
| `ensure [--quiet] [--check-only]` | 一次性自愈（asar 快路径一次 stat，模型配置另行检查） |
| `sync --list / --provider <id> / --all / --dialect` | 用户空间模型同步（更新免疫） |
| `headers --list` / `headers --provider <id> --header-preset <name>` | 修改供应商请求头；可重复传 `--header "Name: value"` |
| `model-rules [--remove] [--dry-run] [--resources dir]` | 应用/移除套件内置的智能配置模型规则（install/restore 自动执行，应用更新还原 builtin 后可单独重跑） |
| `watch` / `unwatch` | 注册/卸载自愈触发器 |

## 请求头预设

模型中心的「🧩 请求头」按钮，或 CLI `headers` 命令，可以为供应商写入/编辑 `config.api.headers`。多个供应商使用相同 Base URL 或模板时，页面 API Key 必须唯一匹配已保存供应商，否则拒绝编辑，避免写错配置。这些设置会保存在当前用户的 `provider_config.json`（写入前自动备份），在可读取该字段的 ZCode 请求链路及 ZCode+ 自动模式中使用；保存后需完全退出并重启 ZCode。

内置模板：`none`、`codex`、`claude-code`、`gemini-cli`、`cursor`、`aider`、`continue`。模板是**可编辑的兼容标识**，不是各产品的版本化请求头完整复刻；例如 Codex 使用稳定的 `originator: codex_cli_rs`，其他 Agent 使用版本无关的客户端标识。自定义 JSON 头可在模板上编辑/覆盖。认证头和 `Content-Type` 由供应商/协议管理，禁止在自定义头中设置；`Host`、`Content-Length`、连接控制头及 ASCII 控制字符也会被拒绝。ModelHub 对同源重定向继续请求、跨域时丢弃请求头；CLI 与 ZCode+ 的 fetch 请求遇到重定向会直接失败，避免自定义头被转发到其他域。CLI 写入前要求 ZCode 已退出；若确需关闭运行中的实例，可显式传 `--force-close`。

```bash
node bin/zcode-suite.mjs headers --list
node bin/zcode-suite.mjs headers --provider <id> --header-preset codex
node bin/zcode-suite.mjs headers --provider <id> --header-preset claude-code --header 'x-client: zcode'
node bin/zcode-suite.mjs sync --provider <id> --header-preset codex  # 仅本次模型同步生效
```

ZCode+ 的「手动连接」设置也有预设和自定义 JSON 请求头；自动模式则沿用所选供应商配置。ZCode 自身聊天流量是否消费 `api.headers` 取决于对应版本的 provider 实现。

## 供应商错误自动继续插件

`plugins/` 提供可独立安装的 `provider-error-continue` 插件及 marketplace 描述。它只在 Stop 事件包含可重试的供应商状态、网络故障时请求继续；凭证、计费、永久配额和无效请求不会触发，`stop_hook_active` 为 true 时停止重入。它独立于 asar 套件，安装方式按 ZCode 的插件管理器处理。

## 安全模型（继承并统一）

- ZCode 运行中一律拒绝写入（`--force-close` 才写，自动模式一律延迟）；
- 上游两项目的异构补丁标记在位时拒绝叠加；
- macOS 检测 `ElectronAsarIntegrity`，启用时明确拒绝注入（CLI 层不受影响）；
- 手术式重打包：原数据区逐字节保留、`app.asar.unpacked` 不动、临时文件 +
  fsync + 尺寸/哈希读回校验 + 原子改名，任何一步失败原文件分毫未动；
- 备份按哈希冷存、只增不覆盖、保留最近 2 个版本；
- API key 只进用户自己的配置，不写日志、不进 manifest、错误自动脱敏；
- AppImage 只读镜像不支持注入（CLI 层可用）。

## 已知限制

- zcode+ 旧版「CDP 常驻控制器 + 调试端口」模式未纳入本项目：asar 注入版是其
  官方推荐替代（无常驻进程、无调试端口）；本仓库只包含 zcode-suite，
  旧独立控制器不在版本库中（历史上游快照可查）。
- ZCode 若未来启用 asar 完整性 fuse 或大幅调整 out/ 布局，注入层失效
  （doctor 会明确报告），CLI/技能层不受影响。
- `install --only` 单特性安装后，`ensure` 只恢复该特性（以 manifest 记录
  为准）；未装过的特性不会被自动补装。
- 会话回退依赖 ZCode 运行时内置的 `/rewind cascade conversation` 与 `/fork`
  斜杠命令;若上游移除或改名,面板仍可列出历史,但「回退/分叉」会失败(面板显示运行时返回的错误)。
  受信写入只接受斜杠命令,不注入任意文本。

## License

MIT。上游致谢：model-hub 融合
[HHQ-666/zcode-model-puller](https://github.com/HHQ-666/zcode-model-puller) 与
[CSSZYF/zcode-modelhub-patch](https://github.com/CSSZYF/zcode-modelhub-patch)；
zcode+ 提示词增强为 WorkBuddy 功能的社区移植，页面图标改编自
[Lucide](https://lucide.dev)（ISC）。
