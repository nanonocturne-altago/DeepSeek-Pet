# DeepSeekPet 0.2.3 构建与维护

独立桌面版共用一份源码。Electron 主进程入口是 `electron/main.cjs`，本地 HTTP 服务在 `electron/server.cjs`。esbuild 把 `electron/renderer/main.ts` 和 `src/client/` 的渲染逻辑打包为 `dist/renderer.js`。DSH 插件由 `src/host/` 和同一套客户端代码构建。

## 从 macOS 构建 Windows 便携版

使用干净的 Git 检出目录，避免把历史产物或个人数据带入包内。已验证的环境使用 Apple 芯片、Node.js 26.8.1 和 pnpm 11.20.0。首次构建需要下载依赖、Electron 和打包工具。项目的 `pnpm-lock.yaml` 固定了 Electron 40.10.6、electron-builder 26.15.3 和 esbuild 0.25.12。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck
sh scripts/build-windows.sh
```

`--ignore-scripts` 适用于交叉打包。构建器会获取目标平台的 Electron，无需先启动桌宠。若要在开发机直接运行 Electron，还需安装对应平台的 Electron 运行时。

脚本依次构建 x64 和 ARM64，调用 macOS 自带的 `ditto` 压缩，只向项目内的 `release/` 写入分发包。两个架构共用该目录，请勿并行执行。原有的 `npm run dist:win` 只构建 x64，并额外复制到项目外的 `../../pack_output/WIN/`。复现下述校验值时请使用上面的 pnpm 安装方式与脚本，其他安装方式可能生成不同的渲染文件。

| 架构 | 解包目录 | 分发文件 |
| --- | --- | --- |
| x64 | `release/win-unpacked/` | `release/DeepSeekPet-0.2.3-win-x64.zip` |
| ARM64 | `release/win-arm64-unpacked/` | `release/DeepSeekPet-0.2.3-win-arm64.zip` |

## 从 macOS 构建 Apple 芯片版

安装依赖后，在项目根目录运行以下命令。若已运行 Windows 构建脚本，第一步可以省略。

```sh
pnpm run build:app
node node_modules/electron-builder/out/cli/cli.js --mac dmg --arm64 --config.mac.identity=- --publish never
```

生成的 `release/DeepSeekPet-0.2.3-mac-arm64.dmg` 内含使用 ad hoc 签名的应用，未经 Apple 公证。可用 `hdiutil verify` 检查磁盘映像。应用包内 `Contents/Resources/app.asar` 的 SHA-256 与下表中的 Windows 版本相同。

## 校验构建

```sh
shasum -a 256 release/win*-unpacked/resources/app.asar
shasum -a 256 release/win*-unpacked/DeepSeekPet.exe
```

| 0.2.3 运行文件 | 参考 SHA-256 |
| --- | --- |
| Windows 两个架构的 `resources/app.asar` | `baefc72ead617d31fbcfb11a433417314b8dfef52b96ff4a7cae782064c4b776` |
| x64 主程序 | `297b59915871eda31df458710f213dcf6876563081aed319bf8f14d9a08c861c` |
| ARM64 主程序 | `49a9071ba0b6d7fecc5604deff121a167e09355548b72f70c119fa4f274cf330` |

压缩时间和 macOS 元数据会影响 ZIP 的哈希。比较时请核对解压后的文件。真实 Windows 环境中的托盘、多屏拖动和写入权限需要另行测试。

## 历史版本

同一版本号可能有多次构建。以下提交能重建对应 Windows 包的运行文件。旧版本请在独立目录检出，不要将旧锁文件用于 0.2.3。

| 版本与形式 | 源码提交 | Electron |
| --- | --- | --- |
| 0.2.1 早期单文件 EXE | [a899235](https://github.com/nanonocturne-altago/DeepSeek-Pet/commit/a8992358439c0b0d73cf3f381160088d30c70e00) | 31.7.7 |
| 0.2.1 Release ZIP | [afaf3fd](https://github.com/nanonocturne-altago/DeepSeek-Pet/commit/afaf3fda1a1f21643b58eab7c0a6f9b1245a5e9a) | 31.7.7 |
| 0.2.2 ZIP | [eab0290](https://github.com/nanonocturne-altago/DeepSeek-Pet/commit/eab02903f55b6fc82547c5378a280b3fbad56782) | 40.10.2 |

0.2.1 的发布包包含标签之后加入的多屏支持。0.2.2 的旧 npm 锁文件中 Electron 的版本号与完整性校验值不匹配。复建旧版时，先用 `npm ci --ignore-scripts` 安装依赖并用 `npm run build:app` 构建渲染文件，随后显式指定对应的 Electron 版本。例如在 0.2.2 对应的提交中构建 x64 目录可执行以下命令。

```sh
node node_modules/electron-builder/out/cli/cli.js --win dir --x64 --config.electronVersion=40.10.2 --publish never
```

构建 ARM64 时将 `--x64` 换成 `--arm64`。早期的单文件 EXE 使用 `--win portable`。建议使用新版本的 ZIP 形式，早期自解压版本存在临时目录丢失数据的风险。

## 数据目录和测试

macOS 使用 `~/Library/Application Support/DeepSeek.Pet/`。Windows 在可写的程序目录中使用 `anime/`、`sound/` 和 `data/`，只读时回落到用户数据目录。升级前请先备份自己的数据。不要将个人配置、凭据或账本提交到仓库。

Windows 首次迁移时会尝试把旧的 `motion/` 改名为 `anime/`。0.2.3 按服务商分别维护 11 类动画，原有分类归入 `anime/deepseek/`。Moonshot 国内和国际共用 `anime/kimi/`，自定义服务商使用 `anime/自定义/`。

单独测试本地服务时，可以把 `HOME` 和 `DSH_PET_USER_DATA` 指向空的临时目录后由 Node.js 调用 `require('./electron/server.cjs').startServer()`，防止自动迁移读取实际用户数据。服务默认监听本机回环地址的随机端口。
