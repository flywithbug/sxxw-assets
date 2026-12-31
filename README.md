# TimeTrails 足迹年鉴

2020—2026 年，10 个地区各有 7 个主封面，另有 3 个探月主题。每个主题只有一张无字 JPEG，原始尺寸为 780 × 1688。页面和 App 各自排版标题与寄语。所有内容均为公共静态文件，无需数据库、API 密钥、R2 或 Pages Functions。

## 发布目录

Cloudflare Pages 的输出目录为 `public`，使用 Git 集成时可将构建命令设为 `node scripts/yearbook.mjs --check`。本仓库已保存发布结果，不需要安装依赖。备用静态站同样发布 `public/` 的内容。页面内均使用相对路径，支持站点部署在子路径下。

- `index.html` 展示单个地区和年份，切换时才请求对应插画。
- `timetrails/yearbook/manifest.json` 的 `items` 按 `code`、`year` 和 `altTheme` 联合定位。每个 `image` 都与清单位于同一目录。大小单位为字节。完整 SHA-256 使用小写十六进制。
- `TT-地区-年份[-moon]-散列前12位.jpg` 采用不可变网址。新图发布后，旧图继续供仍使用旧清单的客户端读取。
- `_headers` 指定 Pages 上插画缓存一年、清单缓存五分钟。根目录有独立 `404.html`，丢失文件不会返回首屏 HTML。

## 更新与校验

使用 Node.js 20 或更新版本，在本站仓库根目录运行命令。资料保存在 `source/yearbook/` 下，`catalog.json` 保留原始事件、文案、译文、出处及旧制作文件名。初始 JPEG 直接提取自便携版中的无字预览。只需在首次导入完整原始材料时运行 `node scripts/import-preview.mjs <年鉴制作目录>`。日常更新无需制作目录。

1. 更新 `source/yearbook/catalog.json`，同时放置相应的 `CN-2027.jpg`、`JP-2027.jpg` 或额外主题 `US-2027-moon.jpg` 等文件。更新已发布的插画时只替换源文件。勿覆盖已发布的散列文件。
2. 运行 `node scripts/yearbook.mjs` 生成清单及插画，或加上 `--ios ../TimeTrails` 同步更新相邻的 iOS 仓库。iOS 只导出 `AnnualCovers.json` 和全部 CN 插画至 `TimeTrails/TimeTrails/SupportFiles/AnnualCovers/`。国内插画随下一次 App 构建生效。
3. 运行 `node scripts/yearbook.mjs --check` 只读复核。要一并检查 iOS，执行 `node scripts/yearbook.mjs --check --ios ../TimeTrails`。确认新图与清单一起发布到静态站。保留旧网址以供历史版本客户端访问。
4. 发布后运行 `node scripts/verify-host.mjs https://assets.sxxw.site/` 验证清单和两张非内置插画。使用 `--all` 逐张比较所有图片。备用源可替换为对应的 HTTPS 站点根地址，含项目子路径。部署检查要求 HTTP 200、正确的 MIME 类型与发布目录字节完全一致。
