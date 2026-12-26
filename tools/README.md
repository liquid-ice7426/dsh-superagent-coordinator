# tools/ — profile 安装、回滚与隔离 E2E

这些脚本只操作**显式指定的 profile**；不访问真实 Session，不复制凭据。默认目标是
`$DSH_HOME/profiles/desktop`（或 `~/.dsh/profiles/desktop`）。**手工安装到 desktop 前先备份并完全重启 DSH**。
隔离测试始终用 `--profile <临时目录>` 并设置独立的 `DSH_HOME`。

> 普通用户优先用官方 `dsh plugin --profile <profile> add github:liquid-ice7426/dsh-superagent-coordinator#v0.2.2`；
> 这些脚本是离线/手动安装与回滚的备用路径（例如 GitHub 不可达或需要精确控制复制内容时）。

## 文件

| 文件 | 作用 |
|---|---|
| `install-profile.mjs` | 按 `package.json#files` 复制本包到 `<profile>/node_modules/dsh-superagent-coordinator`；备份 `package.json` / `cordis.patch.yml`；写 `file:` 依赖并追加 `dsh.profile.bundles` |
| `revert-profile.mjs` | 移除依赖、bundle 条目与复制目录；保留备份。`--restore-backup <file>` 可恢复安装前 manifest |

安装器要点：

- 依赖写成 **`file:<profile>/node_modules/dsh-superagent-coordinator`**（指向 profile 内副本），**不是** `link:` 回源码目录。
- 不删除、不改写其他插件、依赖或 bundle 顺序；只处理本包的条目（重复项会去重）。
- `--strict`：缺少 `lib/index.js`、`lib/tools.js`、`lib/client.js`、`lib/report-tools.js`、`cordis.patch.yml`、`icon.svg`、`locale/{en,zh}.json` 时拒绝安装；`README.md`/`INSTALL.md` 等可选文件缺失只 warning。
- `--dry-run`、`--json` 可用于检查和脚本集成；`--no-backup` **未实现**（始终备份 manifest/patch）。
- 安装/回滚后必须**完全重启 DSH**（Host 服务、preset、client bundle 都在启动时加载）。
- 脚本不读取或修改 `$DSH_HOME/superagent/` 数据；升级前请自行备份 Case 账本。

```sh
node tools/install-profile.mjs --dry-run --json
node tools/install-profile.mjs --json

# 指定 profile（例如隔离测试）
node tools/install-profile.mjs --profile "<profile-dir>" --strict --json

# 回滚
node tools/revert-profile.mjs --profile "<profile-dir>" --json
node tools/revert-profile.mjs --profile "<profile-dir>" --restore-backup "<profile-dir>/package.json.bak-superagent-<timestamp>"
```

## 隔离 E2E（开发/复核）

E2E 需要本机 DSH Desktop/CLI 与无头 Edge，通过环境变量指定路径：

```sh
$env:DSH_NODE_EXECUTABLE = "<DSH executable>"
$env:DSH_BIN = "<path-to>/dsh/lib/bin.js"   # app.asar 内的 dsh/lib/bin.js 需先解包
$env:EDGE_PATH = "<msedge executable>"
node test/host.e2e.mjs --port 51640 --results tmp/e2e
```

脚本会：

1. 在 `tmp/e2e-home-<stamp>/` 建临时 `DSH_HOME`，用 `--profile superagent-e2e --from-default-profile web --dump-config` 生成隔离 profile；
2. 调 `tools/install-profile.mjs --profile <dir> --strict --json` 安装；
3. 用 `ELECTRON_RUN_AS_NODE=1` 启动 Host，等待 `dsh web: http://...`；
4. 启动无头 Edge + CDP，验证 RPC、插件页、模式菜单、dock/面板、建案、目标只读、撤销、seeded pending、秘书流程、worker、交付/退回/验收/拒绝、升级、暂停/恢复、标签等；
5. 默认删除临时 `DSH_HOME`；`--keep` 保留现场。结果与截图写入 `--results` 目录（`result.json`、`checks.txt`、`host*.log`、`install.json`、`screenshots/`）。

可选参数：`--home <dir>`（**拒绝** `~/.dsh` 或包含用户 home 的路径）、`--results <dir>`、`--port <n>`（run B 用 `n+1`）、`--legacy-only` / `--v02-only`。

> E2E 不读取/写入真实 `~/.dsh` 或 desktop profile；无模型凭据时模型回合按预期 `MISSING_CREDENTIAL`，只验证到 goal 首轮/派工与状态机/UI/接口/工具挂载。真实模型长跑未验证。截图可能包含运行机器路径，**不要提交到仓库**。

## 与官方安装路径的关系

- `dsh plugin [--profile <name>] <pnpm args...>` 把参数转发给 profile 目录的 pnpm；这是普通用户安装已发布包/GitHub 仓库/Release tarball 的推荐方式。
- 本仓库的 E2E 使用自动复制流程而不是 `dsh plugin add`，以便把临时 profile 的安装完全限制在隔离目录内（`dsh plugin add <本地目录>` 在某些版本会产生 `link:` 回源码目录）。
- `tools/install-profile.mjs` 只作为备用/离线安装器；发布到 npm 或提交目录收录不是本仓库当前步骤。
