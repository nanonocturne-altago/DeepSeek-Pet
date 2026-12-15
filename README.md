# DeepSeek娘 · 桌宠插件（dsh-pet 整合版）

在 DeepSeek Harness（DSH）Web 界面中生活的透明动画桌宠：97 套生成动画、点击互动、拖拽、漫游、余额展示、记账、音效与汉堡菜单，开箱即用。本仓库为整合与增强版本，代码与素材来源见下文。

📝 **更新日志**：[update log.md](update%20log.md) —— 每次更新新增了哪些功能、修复了哪些 Bug、发布了哪些版本。

---

## 一、代码与内容来源

本产品是多方成果的整合体，各部分归属如下：

| 部分 | 来源 | 作者 |
| --- | --- | --- |
| 插件骨架、动画引擎（动画链/双缓冲切换）、漫游与拖拽、余额事件动画（6 档）、系统通知、三层配置体系、设置页、`/balance` 命令，以及全部 97 套动画素材（webm/mov 双格式）、配套字体与图标、动画与余额风格设计 | 原版 **dsh-pet** 开源包（MIT License，包内署名为 PC2005-cloud）——本整合版魔改的基底 | @宇宙之外的浩瀚宇（bilibili） |
| 桌宠角色形象设计 | @ZipZipPipe（bilibili） |
| 汉堡菜单、点击显示余额、记账模式（本地记账 / 实时·令牌）、按压/松手音效、峰谷定价换算 | 移植自 **DSH 小鲸鱼余额挂件**（dsh-whale-widget） | @月匠（bilibili） |
| Safari 兼容（自动切换 HEVC-alpha mov）、汉堡菜单集成、动画频率（间隔）滑块、贴边优化、音效目录动态扫描、鸣谢弹窗、API key 管理弹窗、界面细节调整 | 本整合版的本地开发部分 | nanonocturne-altago（github） |
| 余额数据 | DeepSeek 官方 API（`/user/balance` 文档化接口） | DeepSeek |
| 运行宿主 | DeepSeek Harness（DSH，v0.1.1-rc.2+） | DeepSeek |

> 鸣谢信息与插件内的「鸣谢」弹窗保持一致；上游原版 dsh-pet 的 MIT License 文件随包保留。

## 二、与原版 dsh-pet 相比的变化

### 新增功能

- **悬停汉堡菜单**（悬停宠物时在角色头部右上方浮现）：大小、音效、音量、动画间隔、用量模式五项设置，即调即生效并持久化
- **点击显示余额**：点击宠物立即刷新余额并弹出气泡（余额 + 今日已用），叠加原有点击互动动画
- **双模式用量统计**：「本地记账（推荐）」= 余额差值自动累计（免令牌、跨天归档）；「API 实时」= 平台实时用量按峰谷价换算（需平台令牌，缺失时自动回落记账）
- **按压/松手音效**：两套自带音效，支持自定义——向 `assets/sound/` 丢入 `名称1.mp3`+`名称2.mp3`（1=点击声、2=松手声）即成对识别，每次打开菜单实时扫描目录（详见下文命名规则）
- **打开音效目录按钮**：音效行右侧「···」按钮，一键在系统文件管理器打开音频目录（路径随插件自身位置解析，整体搬家不失效）
- **动画间隔滑块**：0–90 秒线性调节动画之间的停顿（最左 +90s，最右保持原有无缝衔接；交互触发不受间隔影响）
- **Safari 兼容**：运行时自动识别 Safari 并切换 HEVC-alpha `.mov` 素材，杜绝 VP9-alpha webm 在 Safari 下的黑底问题
- **贴边优化**：统一贴边边距 + 10px 安全垫，宠物可贴近窗口边缘站立（约 60px 处），动画切换零跳跃、零闪烁（极端宽幅动画仅峰值帧微量截断）
- **鸣谢弹窗**：菜单内「鸣谢」按钮，展示全部贡献者（含 B 站主页超链接）
- **API key 管理弹窗**：在界面内输入/更新/清空插件本地保存的 DeepSeek API key（本地优先，清空回落 DSH 凭据存储）
- **细节调整**：悬停提示显示「DeepSeek娘」、用量下拉改为双按钮切换、菜单按钮贴近角色头部等

### 完善与修复

- 菜单顶部空间不足时自动翻转到按钮下方弹出（不再超出视口）
- 菜单/弹窗 z-index 提升，避免被宠物命中层拦截
- 设置加载后菜单控件与持久化值同步（修复滑块 UI 不刷新问题）
- DSH 宿主 React jsx 工厂 `null` props 兼容（`h('div', null)` 运行时崩溃修复）

### 无删减

原版 dsh-pet 的全部功能（动画链、点击互动、拖拽、漫游、余额 6 档事件动画、系统通知、三层配置、设置页、`/balance` 命令）均完整保留。

## 三、安装与构建

### 独立桌面版（DeepSeekPet）——推荐，无需任何依赖

| 平台 | 下载文件 | 安装方式 |
| --- | --- | --- |
| macOS（Apple 芯片） | `DeepSeekPet-<版本>-mac-arm64.dmg` | 打开 dmg，将应用拖入「应用程序」 |
| Windows（Intel/AMD） | `DeepSeekPet-<版本>-win-x64.zip` | 解压到任意可写文件夹 → 双击 `DeepSeekPet.exe` |
| Windows（ARM64） | `DeepSeekPet-<版本>-win-arm64.zip` | 同上 |

在 [Releases](https://github.com/nanonocturne-altago/DeepSeek-Pet/releases) 选择对应平台的安装包。**0.2.3 是预发布版**，macOS 应用使用 ad hoc 签名，未经 Apple 公证。Windows 包未做代码签名。安装前请核对随版本提供的 SHA-256 校验值。

如需从源码打包，请参阅[桌面版构建说明](PROJECT_HANDOFF.md)。macOS 和两种 Windows 架构共用同一份源码。

**首次运行与数据目录**

Windows 版建议解压到可写目录。程序所在目录只读时，用户数据会回落到系统的用户数据目录。升级前请备份自己的动画、音效和设置。

| 平台 | 动画 DIY 目录 | 音效目录 | 数据目录 |
| --- | --- | --- | --- |
| macOS | `~/Library/Application Support/DeepSeek.Pet/anime/` | `~/Library/Application Support/DeepSeek.Pet/sound/` | 同母目录 |
| Windows | exe 同级 `anime/` | exe 同级 `sound/` | exe 同级 `data/` |

动画目录按「服务提供商」分一级文件夹（`anime/deepseek/`、`anime/kimi/`、`anime/自定义/`……菜单「提供」切换后自动跟随），提供商文件夹内再按触发类别分 11 个中文文件夹（待机/转身/移动/点击/拖曳/余额/小动作/玩耍/吃什么/时节/文字），支持 `webm / GIF / APNG / PNG` 混用——丢入或替换文件约 1 秒自动生效（菜单「自定动作」按钮一键打开当前提供商的动画文件夹；文件夹缺素材时回落包内原版动画）。

### DSH 插件版（源码构建）

### 下载仓库（二选一）

**方式一：仅运行必需文件**（不含「原UP主的资源文件」，下载更快，推荐只想安装使用）

```bash
git clone --filter=blob:none --sparse https://github.com/nanonocturne-altago/DeepSeek-Pet.git
cd DeepSeek-Pet
git sparse-checkout set --no-cone '/*' '!/原UP主的资源文件'
```

**方式二：完整下载**（含「原UP主的资源文件」，推荐收藏、学习素材流水线或二次开发）

```bash
git clone https://github.com/nanonocturne-altago/DeepSeek-Pet.git
cd DeepSeek-Pet
```

### 安装与构建

```bash
# 1. 安装依赖
npm install
# 2. 构建（生成 lib/ 并注入 .webm 播放扩展名）
npm run prepare:webm
# 3. 装入 DSH web profile（DSH ≥ 0.1.1-rc.2）
dsh plugin --profile web add link:<本目录绝对路径>
# 4. 启动
dsh --profile web
```

余额功能需要 DSH 凭据存储中存在 `DEEPSEEK_API_KEY`（或在插件菜单的 API 弹窗中直接保存）。

## 四、自定义音效命名规则

DSH 插件版将音效放在 `assets/sound/` 中。独立版可通过菜单打开音效目录。下面是一组包含点击和松手两段声音的示例。

```
小熊猫11.mp3   ← 点击声（最后一位是 1）
小熊猫12.mp3   ← 松手声（最后一位是 2）
```

- **规则只看最后一位**：文件名最后一个字符是 `1` = 点击声，`2` = 松手声；`1/2` 前面的部分就是下拉菜单里的显示名（支持中文）
- 例：`小熊猫11.mp3` + `小熊猫12.mp3` → 菜单显示「小熊猫1」；`小熊猫21.mp3` + `小熊猫22.mp3` → 菜单显示「小熊猫2」——方便给同一种音效做多种变体
- 独立版 0.2.3 也支持单段音效。只有 `<名称>1.mp3` 时点击播放，松手静音。只有 `<名称>2.mp3` 的组不会显示。

## 五、许可说明

- 本仓库保留原版 dsh-pet 的 MIT License（来自 @宇宙之外的浩瀚宇）
- 角色形象（@ZipZipPipe）、菜单/记账/音效移植（@月匠）与本地整合开发（nanonocturne-altago）归各自作者所有，仅限随本插件使用
- 余额数据来自 DeepSeek 官方 API，使用时请遵守 DeepSeek 平台条款
- 新增的「经验球」「任务结束」单段音效来自月匠的 [DeepSeek Balance Whale Widget v0.3.0](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/tree/v0.3.0)，随仓库保留[上游许可文本](licenses/MeteorNOX-MIT.txt)。

## 六、支持原作者

本整合版建立在以下作者的开放分享之上，请支持他们：

- **@ZipZipPipe**（形象设计）
  - Bilibili：<https://space.bilibili.com/4168597>
- **@宇宙之外的浩瀚宇**（原版 dsh-pet 作者）
  - Bilibili：<https://space.bilibili.com/1364176066>
  - GitHub：<https://github.com/Vast-Beyond-Space/pet-app>
- **@月匠**（菜单/记账/音效移植来源）
  - Bilibili：<https://space.bilibili.com/345797244>
  - GitHub：<https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget>
  - Gitee：<https://gitee.com/meteornox/DeepSeek-Balance-Whale-Widget>

请大家支持原作者，Bilibili关注+投币，谢谢！

## 七、与原包相比移除的内容

本整合包只保留插件**运行所需**的部分（源码、动画素材、音效、字体、图标、构建脚本）。原 UP 主附带的非运行内容已完整导出到本仓库的 **`原UP主的资源文件/`** 目录（按作者分文件夹、保持原目录结构）：

**@宇宙之外的浩瀚宇**（原版 dsh-pet 三层项目）移除的内容：

- 项目介绍与设计文档（README.md / README.en.md / DESIGN.md，含工作流介绍）
- `prompts/` 生成提示词（桌面宠物 10 秒动作提示词、系统通知图标 AI 生成提示词）
- `scripts/` 素材生成流水线脚本（抠图/水印/填充/规范化/HEVC-alpha 编码等 11 个脚本）
- `tools/preview.html` 动画预览工具、`video/watermark_mask_v5.mkv` 水印遮罩源视频
- `assets/screenshots/` 运行截图、`.github/workflows/hevc-alpha.yml` 云端 mov 转码工作流
- 插件包内原版 README（`dsh-pet/README.md`、`dsh-pet/README.en.md`）

**@月匠**（dsh-whale-widget 小鲸鱼余额挂件）移除的内容：

- `README.md` 项目介绍
- `whale-widget-prompt.md` 生成提示词

以上资源的完整副本均随本仓库保留于 `原UP主的资源文件/` 中，供学习、复现素材流水线或二次开发使用。如需下载这些资源，请在克隆仓库时选择「安装与构建」章节中的**方式二（完整下载）**；只安装使用插件则选择方式一即可。

## 八、独立版的用量统计

本地记账根据余额变化估算花费。充值、退款以及其他设备共用账户都可能影响统计。DeepSeek 实时模式需要有效的平台用量数据，数据不可用时会回落到本地记账。没有余额查询接口的服务商不显示余额和预算预警。实际费用请以服务商账单为准。

## 九、免责声明

- 本插件为非官方整合项目，与 DeepSeek 官方及其开发团队无任何关联；余额与用量数据来自公开接口，最终准确性以 DeepSeek 官方数据为准
- 本项目仅供学习与交流，请遵守 DeepSeek 平台服务条款并合理使用；因使用本插件产生的任何直接或间接后果（包括但不限于账号风险、费用支出等）由使用者自行承担，与各位贡献者无关
- 角色形象、动画素材、音频与字体等内容的版权归原作者所有，仅限随本插件使用，请勿单独提取用于商业用途
- 本整合包基于上游 MIT 协议开源项目整合，保留原协议；各部分版权归属详见「代码与内容来源」章节
