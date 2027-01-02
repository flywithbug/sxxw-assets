# SXXW 资源库更新与验收规范

[仓库 Skill](.agents/skills/sxxw-assets/SKILL.md) 负责选择流程，[README](README.md) 记录生成命令。这里定义兼容性和验收条件。资源数量、散列、批次和版本号从目标提交的清单获取。修改清单格式、下载路径或发布流程时，同步检查客户端、生成器、验证脚本和本规范。

避免过度防御性编程。保留源数据校验、产物完整性和历史下载兼容性检查。内部步骤复用已验证的结果，不重复校验同一条件，也不为假设场景添加兜底分支。

## 按变更选择入口

| 变更 | 修改与生成 | 验收重点 |
| --- | --- | --- |
| 足迹年鉴 | 在[源目录](source/yearbook/) 按需修改文案或原图，运行 [yearbook.mjs](scripts/yearbook.mjs) | 地区、年份和主题联合唯一。另核对新图为 780 × 1688 无字 JPEG，替换后新旧图片都能下载。只改文案时复用原图 |
| 边界库、地球数据、插图 | 使用同批 TimeTrails 源文件，按需运行 [boundaries.mjs](scripts/boundaries.mjs) 和 [resources.mjs](scripts/resources.mjs) | 三库批次一致并保留署名，分片顺序和解压后内容正确。检查改动是否影响下游索引与 App 清单 |
| 城市目录、归属、分区 | 按依赖运行 [city-guide.py](scripts/city-guide.py) 和 [city-districts.py](scripts/city-districts.py) | 目录与预览包对应同版图鉴。区分[行政面、代表点和待核实条目](docs/city-boundary-relations.md)，按[分区依据](docs/city-districts.md)验证子地名 |
| 分块地标与年鉴图案 | 复用原始地标、封面和上游清单，运行 [app-packs.py](scripts/app-packs.py) | 逐幅对照旧图，校验主题文件与 App 索引、不可变地址。新旧地图清单分别递增，保留旧下载和安装兼容性 |
| App 地图资源及最低版本 | 先更新受影响的上游产物，用 [map-data.mjs](scripts/map-data.mjs) 生成基础清单，再按顺序生成第二、三代清单 | 对比上一版的文件名、路径、散列、版本和功能要求。核对实际安装结果 |
| 到访城市 | 复用第二代边界分片，用 [visit-index.py](scripts/visit-index.py) 生成第三代清单和增量 | 核验基础与最终主库的大小、摘要，校验到访表与行政区、点亮区域和图鉴编号一致。解压后的增量最多 32 MiB，旧版清单及分片继续可用 |
| 预览页面和下载交互 | 在 [public/](public/) 维护 HTML、CSS、JS 和 Worker，保留相对路径 | 用本地静态站验证受影响页面的窄屏和桌面布局、筛选、详情、下载与失败恢复。地图改动还要验证切换区域和分区选择 |
| 发布或校验逻辑 | 对照 [工作流](.github/workflows/check-assets.yml)、[统一检查](scripts/check-assets.py)、[线上检查](scripts/verify-host.mjs) 和 [响应头](public/_headers) | 验证正常资源通过、相关损坏样本在临时目录被拦截。仅改文档或技能时核对链接、示例、元数据和差异 |

## 保持旧版可用

- **保留旧下载地址与字节**，包括旧清单引用、当前清单已不再列出的图片、分片、图集、归档和预览包。保留 `boundaries/parts/` 和 `resources/files/` 等历史路径。迁移页面时检查旧首页引用的 CSS、JS 和深链接。旧版年鉴首页依赖 `public/yearbook.css` 和 `public/yearbook.js`，即使新版页面不再引用，统一检查仍要求两者存在且非空。
- **按清单类型解析路径**。年鉴、边界、素材、城市预览的相对路径以各自清单所在目录为准。App 的[三代地图清单](public/timetrails/map-data/)中 `parts[].path`、`packed.path` 和 `visitIndex.part.path` 相对 `/timetrails/`。继续兼容已有客户端的字段、编码、文件集合和校验方式。格式有破坏性变化时，保留旧入口并先验证新旧客户端。
- **区分托管和客户端限制**。Pages 的单文件上限为 25 MiB。App 每个下载项最多 24 MiB，清单最多 128 KiB，整套下载最多 384 MiB，解压后最多 512 MiB。每份边界库按顺序拼接全部分片后再解压。分别核对下载项、还原文件的字节数和 SHA-256，三库 `application_id` 与图鉴和 App 清单一致。
- **App 清单有任何内容变化都要递增 `revision`**，包括仅调整 `requiredRevisions`。只为明确指定的 `lightMap`、`globe`、`puzzle`、`atlas` 设置最低版本，范围为 1 到本次版本，其他功能继承原要求。仅调最低版本时，`files` 连同所有分片必须保持一致。回退数据也要用更高版本重新发布，避免客户端拒绝降级。
- **只发布远端数据时保持 App 内置数据不变**。年鉴生成时传入 `--ios` 会写入 TimeTrails。年鉴备用源由 `sxxw-site` 单独发布到 `https://sxxw.site/apps/timetrails/yearbook/`。按授权同步对应仓库，本仓库无需启用 GitHub Pages。

## 发布前

Git 的 `main` 和 `master` 分支均保持线性提交历史，不引入合并提交。同步时优先快进，分叉时只将本次尚未推送的提交变基到对应远端分支的最新提交上，不改写已共享的历史。

1. 从 GitHub 和 Pages 记录当前远端与生产 SHA，核对即将推送的所有提交。用 `git status -sb` 和 `git diff --cached --name-status` 单独检查未跟踪文件及已暂存的删除。用 `git diff --no-renames --name-status --diff-filter=DMT "$base" "$candidate" -- public/` 对比生产和候选提交，逐项区分允许更新的页面、清单和必须保留的下载文件。
2. 在候选版本根目录执行 `python3 scripts/check-assets.py`。它验证页面入口、静态引用、大小及各类资源。它只看当前文件，历史地址和版本变化要另与基准提交比较。涉及城市和地图时，加跑 [README 中的六组测试](README.md#城市图鉴与地图预览)。
3. App 清单或安装约定变化时，有对应 TimeTrails 工程的 macOS 环境可从该工程根目录运行 `python3 -B comm/tests/run_map_resource_regressions.py --site ../sxxw-assets/public/timetrails`。使用独立候选目录时替换 `--site` 路径。核验正常安装、损坏拒绝和旧版恢复。无法执行时说明缺失条件。

## 发布与线上验收

| 环节 | 通过条件 |
| --- | --- |
| GitHub | `flywithbug/sxxw-assets` 的 `main` 指向预期 SHA。检查该次 push 触发的 `Check static assets`，包括功能测试、历史文件保护和版本递增检查 |
| Cloudflare Pages | 项目 `sxxw-assets` 的生产分支为 `main`，根目录为仓库根，Build command 为 `python3 scripts/check-assets.py`，输出目录为 `public`。Production 部署成功，提交与预期一致 |
| 线上下载 | 从目标提交运行下方命令。脚本遍历当前三版地图清单、年鉴封面和主题包。对受影响的旧 URL 另验 HTTP 200、MIME 和原始字节，复核页面入口及缓存头 |

GitHub Actions 与 Pages 的 Git 集成独立触发。推送 `main` 即可触发生产部署，Actions 失败不会自动拦截 Pages。变更构建命令时先推送脚本，再修改项目设置，并重新部署目标提交，检查新部署的 Build settings 和结果。只查看配置时以后台当前值为准。

```sh
node scripts/verify-host.mjs https://assets.sxxw.site/ --all --boundaries --resources --map-data
```

备用年鉴同步后单独运行 `node scripts/verify-host.mjs https://sxxw.site/apps/ --all`。部署失败时保留可用版本，定位出错步骤。下载异常时对比本次部署地址与正式域名，区分产物缺失、响应头错误和缓存。修复时保留已发布文件，避免整站回退移除新清单已引用的资源。交付记录包含提交、检查结果、生产部署链接和未通过项。
