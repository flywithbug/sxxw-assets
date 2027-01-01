# SXXW 资源库

维护入口见[更新与验收规范](SKILLS_SPEC.md)和[仓库 Skill](.agents/skills/sxxw-assets/SKILL.md)。下文记录资源来源、生成命令与清单格式。

目前收录以下 TimeTrails 资源。

- 足迹年鉴覆盖 2020–2026 年的 10 个地区，共 70 张主封面和 3 张探月主题封面。每张都是 780 × 1688 的无字 JPEG，合计约 10.9 MiB。页面和 App 可各自排版标题与寄语。
- 行政区边界包含主库、美国库和境外补充库，均为只读 SQLite。每份数据库压缩后按最多 24 MiB 分片。
- 图集与纹理包含城市检索与地标、地形与季节、夜景与点亮地图共 10 份地球数据。
- App 地图与图鉴更新清单复用以上三份边界库和 10 份地球数据，另含分区库、城市名录、多语言地名与离线地名库，共 19 个文件。
- 年报插图包含原始的 3 张封面与分享插图和 5 张锁屏壁纸，格式为 PNG 或 SVG。

所有内容均作为公共静态文件提供，无需数据库服务、API 密钥、R2 或 Pages Functions。

## 本地预览

在仓库根目录启动静态站。

```sh
python3 -m http.server 4173 --directory public
```

打开 [本地资源库](http://localhost:4173/)。在网格和列表之间切换，按标题、地点、地区名称或代码、年份、文件名搜索，可同时按地区、年份和主题筛选。点开资源可查看大图、年鉴文案和文件信息，也可复制图片地址或下载原图。页首提供 JSON 清单下载。

行政区边界地图进入时读取 `CityLightCountries.bin`，绘制离线的国家和地区轮廓。选中数据库并点击「加载区县边界」后，浏览器的 Web Worker 下载、合并和校验分片，用随站分发的官方 SQLite WASM 打开数据库。平移或放大地图时，Worker 按当前视野查询，画布绘制返回的城市与区县。每张数据库卡片也支持单独下载分片，或「合并并下载 SQLite」。[本地边界地图](http://localhost:4173/boundaries.html)

城市检索与地标、地形与季节、夜景与点亮地图的原始数据支持逐个下载。[本地图集与纹理](http://localhost:4173/downloads.html)

展开 [全球城市图鉴与目录](http://localhost:4173/downloads.html#city-directory) 可按国家和地区、省或州、城市或郡分级筛选，也可以搜索中英文名、别名和 ID。每页 30 条，支持从图鉴打开对应行政区和从地图返回图鉴。

选中城市（例如[北京](http://localhost:4173/downloads.html?q=1816670#city-directory)）后，右侧直接显示城市边界。点击国家或地区小地图可切换主图，再点小地图切回。已收录分区的城市支持点击地图或从下拉列表选择区县。预览按需读取当前区域的边界包，无需下载整份 SQLite。

[地名归属](http://localhost:4173/downloads.html?match=shared#city-directory) 同时展示代表点和所在行政区，[待核实](http://localhost:4173/downloads.html?match=unmatched#city-directory) 列出仅能按坐标定位的原因。详见[图鉴、边界与点亮关系盘点](docs/city-boundary-relations.md)。

按用途浏览封面与分享插图、锁屏壁纸，可打开或下载每张原图。[本地年报插图](http://localhost:4173/resources.html)

这些预览和下载功能在浏览器中运行。TimeTrails App 通过独立的更新清单按需安装地图和图鉴。到访统计使用行政边界库中的城市资料，已安装的数据可离线使用。

## 发布目录

本地与 [GitHub Actions](.github/workflows/check-assets.yml) 使用同一条命令检查发布目录。需要 Node.js 20 或更新版本和带 SQLite 的 Python 3.9 或更新版本，无需安装第三方依赖。

```sh
python3 scripts/check-assets.py
```

脚本只读检查首页、404 页、`_headers`、HTML 中的站内引用和 [Cloudflare Pages 的单文件 25 MiB 限制](https://developers.cloudflare.com/pages/platform/limits/)，再逐项校验年鉴、边界库、图集与插图、城市图鉴、城市分区和 App 地图清单。任何一项失败都会以非零状态退出。

推送到 `main`、向 `main` 发起拉取请求或在 Actions 页面手动运行时，工作流还会执行城市和地图测试，检查历史下载文件是否被修改或删除，并要求 App 地图清单变更时递增 `revision`。在 `main` 手动运行时与上一个提交比较。

Cloudflare Pages 通过 Git 集成独立发布 `main`，不会等待 Actions 结果。Build command 使用 `python3 scripts/check-assets.py`，输出目录为 `public`，校验失败时停止发布。备用静态站同样发布 `public/` 的内容。页面内均使用相对路径，支持站点部署在子路径下。

- `index.html` 读取发布清单生成资源库预览。更新清单后，新资源会自动出现在页面上。
- `timetrails/yearbook/manifest.json` 的 `items` 按 `code`、`year` 和 `altTheme` 联合定位。每个 `image` 都与清单位于同一目录。大小单位为字节。完整 SHA-256 使用小写十六进制。
- `TT-地区-年份[-moon]-散列前12位.jpg` 采用不可变网址。新图发布后，旧图继续供仍使用旧清单的客户端读取。
- `timetrails/boundaries/manifest.json` 是边界库清单。`timetrails/boundaries/archives/<发布编号>/` 保存各版的分片。`timetrails/boundaries/parts/` 继续提供历史地址，返回原有分片字节。
- `timetrails/resources/manifest.json` 是图集与纹理及年报插图的清单。`timetrails/resources/` 下的 `archives/`、`data/` 和 `images/` 分别保存压缩图集、地球数据和年报插图，文件名含内容散列。历史 `timetrails/resources/files/` 地址仍返回原有文件字节。
- `timetrails/map-data/` 保留三代 App 清单。基础版 `manifest.json`、提供分块地标的 `manifest-v2.json`、在边界主库增加到访城市表的 `manifest-v3.json` 均以 `timetrails/` 为下载路径基准。各版本复用已有分片，补充文件存放在 `map-data/archives/`。
- `timetrails/city-guide/manifest.json` 将城市目录和三份 SQLite 的版本与边界关联索引绑定。`index`、`subdivisions`、`coverage` 分别记录行政面与点亮归属、分级筛选关系、补充关联与待核实原因。地标图沿用同一目录 ID 的矢量路径。
- `previews` 指向城市轮廓索引，按目录 ID 查找 `data/outlines-*.bin`。每包约 512 KiB，同一城市和下辖区县的原始边界面保存在一起。`timetrails/city-guide/districts.json` 索引补充分区包 `data/districts-*.bin`，与城市目录使用同一份图鉴校验值。两类包的相对路径均以 `timetrails/city-guide/` 为基准。
- `_headers` 指定 Pages 上图片、分片和素材文件缓存一年，清单缓存五分钟。根目录有独立 `404.html`，丢失文件不会返回首屏 HTML。

## 年鉴更新与校验

使用 Node.js 20 或更新版本，在本站仓库根目录运行命令。资料保存在 `source/yearbook/` 下，`catalog.json` 保留原始事件、文案、译文、出处及旧制作文件名。初始 JPEG 直接提取自便携版中的无字预览。只需在首次导入完整原始材料时运行 `node scripts/import-preview.mjs <年鉴制作目录>`。日常更新无需制作目录。

1. 更新 `source/yearbook/catalog.json`，同时放置相应的 `CN-2027.jpg`、`JP-2027.jpg` 或额外主题 `US-2027-moon.jpg` 等文件。更新已发布的插画时只替换源文件。勿覆盖已发布的散列文件。
2. 运行 `node scripts/yearbook.mjs` 生成清单及插画，或加上 `--ios ../TimeTrails` 同步更新相邻的 iOS 仓库。iOS 只导出 `AnnualCovers.json` 和全部 CN 插画至 `TimeTrails/TimeTrails/SupportFiles/AnnualCovers/`。国内插画随下一次 App 构建生效。
3. 运行 `node scripts/yearbook.mjs --check` 只读复核。要一并检查 iOS，执行 `node scripts/yearbook.mjs --check --ios ../TimeTrails`。确认新图与清单一起发布到静态站。保留旧网址以供历史版本客户端访问。
4. 发布后运行 `node scripts/verify-host.mjs https://assets.sxxw.site/` 验证清单和两张非内置插画。使用 `--all` 逐张比较所有图片。备用源可替换为对应的 HTTPS 站点根地址，含项目子路径。部署检查要求 HTTP 200、正确的 MIME 类型与发布目录字节完全一致。

## 边界库更新与校验

从同一批 TimeTrails 构建产物生成分片，再在本地验证。将清单和新分片一同发布，保留已发布的分片地址。

```sh
node scripts/boundaries.mjs --source ../TimeTrails/TimeTrails/TimeTrails/SupportFiles
node scripts/boundaries.mjs --check
```

输入是 `CityBoundaries.sqlite`、`CityBoundaries-US.sqlite` 和 `CityBoundaries-World.sqlite`。三份库的 `PRAGMA application_id` 必须一致，代表同一批数据。每份库生成一条固定的 gzip 流，按 24 MiB 切片，最后一片可以更小。

下载时以清单 URL 为基准解析每个 `parts[].path`。核验分片的字节数和 SHA-256，按 `parts` 数组顺序拼接，核验所得 gzip 的大小、`compressedMd5` 和 SHA-256，然后解压。再核验 SQLite 的大小、`md5`、SHA-256、`PRAGMA user_version` 和 `PRAGMA application_id`。每片只是 gzip 流的一段，需要拼接后统一解压。`--check` 只用发布目录中的文件完成这些检查。

要把分片恢复为三份 SQLite，可运行下面的命令。目标目录须为新目录，文件通过校验后才输出。

```sh
node scripts/boundaries.mjs --restore /tmp/timetrails-boundaries-restore
```

发布后运行 `node scripts/verify-host.mjs https://assets.sxxw.site/ --all --boundaries`，验证年鉴和边界库的线上清单、图片及分片。

主库同时包含国内和海外城市，美国库与境外补充库共同补足覆盖范围。三份库需同批校验、整套启用，下载中断或校验失败时继续使用上一套可用版本。公开分发时保留库内 `credits` 表提供的来源和许可信息。

## 素材更新与校验

生成器从 TimeTrails 的 `SupportFiles` 和 `Assets.xcassets` 读取源文件。超出静态文件大小限制的 `GlobeAtlas.json` 以单独的 gzip 文件提供，解压后保留原始 JSON 的字节和行格式。其余数据文件和年报插图按原格式逐个发布，其中季节纹理是 App 读取的 plist 蒙版与分块。

```sh
node scripts/resources.mjs --source ../TimeTrails/TimeTrails/TimeTrails/SupportFiles
node scripts/resources.mjs --check
```

## 城市图鉴与地图预览

更新城市目录、边界库或分区数据后，用同批 TimeTrails 随包文件重新生成索引和预览包。请保留旧散列文件，供仍使用缓存清单的浏览器读取。

```sh
python3 scripts/city-guide.py --source ../TimeTrails/TimeTrails/TimeTrails/SupportFiles
python3 scripts/city-districts.py --source ../TimeTrails/TimeTrails/TimeTrails/SupportFiles
```

本地校验发布目录并运行地图测试。

```sh
python3 scripts/city-guide.py --check
python3 scripts/city-districts.py --check
python3 -B scripts/test_city_guide.py
python3 -B scripts/test_city_districts.py
python3 -B scripts/test_visit_index.py
node scripts/test-city-catalog.mjs
node scripts/test-city-map.mjs
node scripts/test-country-outlines.mjs
```

## App 地图与图鉴更新

只增加或更新到访表时直接执行[到访城市增量](#到访城市增量)，保留已发布的前两代清单及其下载文件。若同时更换基础数据，按下列顺序生成各版清单，依次提升版本号。

### 旧版基础清单

生成前两代清单时使用未加入 `visit_cities` 的原始边界主库。将 `legacy` 指向该批次的完整源文件目录，避免把升级后的主库当作旧版基础数据。首次生成使用 `--revision 1`。后续发布从现有清单读取 `revision` 并递增，即使只改一个名称文件也要提升整套版本。上游内容发生变化时，先用同一批 TimeTrails 随包文件更新受影响的边界库、图集、城市索引和预览包。以下命令生成下一版并只读复核。

```sh
next=$(node -p "require('./public/timetrails/map-data/manifest.json').revision + 1")
node scripts/map-data.mjs --source "$legacy" --revision "$next"
node scripts/map-data.mjs --check
```

如需指定功能的最低资源版本，在上面的生成命令末尾追加 `--require 功能=版本号`。例如 `--require lightMap="$next" --require atlas="$next"` 会要求点亮地图和城市图鉴使用本次发布的资源。支持 `lightMap`（点亮地图）、`globe`（足迹星球）、`puzzle`（城市拼图）和 `atlas`（城市图鉴），每个功能最多指定一次，版本号为 1 至本次 `revision` 的整数。未指定的功能继承上版 `requiredRevisions` 中的设置，未设置时最低为 1。原清单没有这个字段且未传 `--require` 时仍省略该字段。只调整最低版本也要递增 `revision`，降低要求时可显式指定较小的版本号。

仅调整最低版本时无需重新生成上游资源，仍需提供同批 `SupportFiles`。生成器会重新压缩补充文件，核对清单差异应只有 `revision` 和指定的 `requiredRevisions` 项。如果 `files` 发生变化，先排查源文件批次与压缩环境。

生成器会核对三库和图集的原始字节，并将 `CityPuzzleDistricts.sqlite`、`CityVisitNames.json`、`GeographicNames.json`、`OSMCityNames.tsv`、`OSMLocalNames.tsv` 和 `WorldCities.sqlite` 分别压缩。归档文件名使用压缩后 SHA-256 的前 24 位。相同版本只允许重复生成相同清单。保留所有历史下载地址，回退数据时也应生成更高版本。

### 分块地标与年鉴图片

旧版继续使用 `map-data/manifest.json` 和原始 plist。第二代使用 `map-data/manifest-v2.json`，在相同的 19 个逻辑文件中只为 `GlobeLandmarks.plist` 增加 `packed`。两个清单分别递增版本，新版版本号高于旧版。新装按 `packed.path` 从 `timetrails/` 下载并核对实际字节和 SHA-256，旧用户可继续使用已校验的 plist。工具逐项验证两种格式的 ID 和原始图形完全相同。

年鉴的高清主题为单张图片资源包，位于 `yearbook/art/`。App 以随包的 `AnnualArt.json` 为准，`map-data/annual-art.json` 供站点校验使用。封面沿用原 JPEG 地址。仅在需要新图时从 TimeTrails 仓库运行 `python3 comm/annual_art/package.py --output "$art"` 生成待发布图案、App 索引和离线小图，保留这次产物。只更新地图时复用已发布文件和对应 App 索引。更新完旧清单与上游文件后，在本站根目录执行以下命令。

```sh
app=../TimeTrails/TimeTrails/TimeTrails/SupportFiles
# 复用线上图案时建立临时输入目录。若已生成新图案，直接使用其输出目录。
art=$(mktemp -d)
cp public/timetrails/yearbook/art/*.car "$art/"
cp public/timetrails/map-data/annual-art.json "$art/AnnualArt.json"
next=$(node -p "Math.max(...['manifest', 'manifest-v2'].map(n => require('./public/timetrails/map-data/'+n+'.json').revision))+1")
python3 scripts/app-packs.py --revision "$next" --app "$app" --art "$art"
python3 scripts/app-packs.py --check
```

### 到访城市增量

第三代清单从第二代派生，首次版本号为 3。19 份文件中仅更新 `CityBoundaries.sqlite` 的安装大小和 SHA-256，并为其增加 `visitIndex`。原有 `parts` 仍是同一套基础分片。到访统计先按行政区归属确定 `visitID`，用主库 `visit_cities` 读取对应的名称、地区、坐标和时区。图鉴和地标可按同一编号另行下载。该表只包含公共地理资料。

使用 TimeTrails 的 `comm/city_icons/boundaries/visit_cities.py` 在同批源文件上生成到访表，保留原始基础主库。以下命令在本站根目录生成新版清单。若首次生成，将 `next` 设为大于第二代清单版本号的整数。

```sh
app=../TimeTrails/TimeTrails/TimeTrails/SupportFiles
next=$(node -p "Math.max(...['manifest-v2','manifest-v3'].map(n => require('./public/timetrails/map-data/'+n+'.json').revision))+1")
python3 scripts/visit-index.py --source "$app" --revision "$next"
python3 scripts/visit-index.py --check
python3 scripts/check-assets.py
```

`--check` 仅使用发布目录，先还原并核验基础三库，再向临时主库写入增量。逐库检查行政区的到访编号与点亮区域一致，检查三库编号的并集与 `visit_cities` 一一对应，并逐项对照图鉴资料。

安装时按 `visitIndex.baseBytes` 和 `baseSha256` 核验基础主库。可复用通过核验的已安装副本，或下载并还原原始分片。单独下载 `visitIndex.part`，校验大小和 SHA-256 后解压，压缩前后上限分别为 32 MiB 和 24 MiB。增量无文件头，每条记录由 4 字节小端无符号页号（从 0 开始）和 4096 字节页面组成。按严格递增的页号覆盖临时副本，追加时不得留空。核对最终主库的大小、SHA-256、数据库版本和 `visitIndex.rows` 后再启用。

更新 App 的内置清单时，将与这 19 份源文件匹配的 `manifest-v3.json` 复制到 `TimeTrails/TimeTrails/SupportFiles/MapResourceCatalog.json`，在 TimeTrails 仓库运行 `python3 -B comm/tests/run_map_resource_regressions.py --site ../sxxw-assets/public/timetrails`。只更新远程数据时，保留旧版 App 及其内置清单。

客户端按数组顺序核验并拼接每个文件的下载项。`encoding` 为 `gzip` 时解压拼接结果，为 `raw` 时保留原始字节。用文件级别的 `bytes` 和 `sha256` 核对安装内容，用 `boundaryApplicationId` 核对三库批次。整套校验完成后再切换版本。网页的城市和分区预览包仅用于浏览器展示。

发布后可一次校验全部线上资源。`--resources` 会检查图鉴和分区清单、各份索引及其引用的所有预览包。JSON 文件应返回 `application/json`，二进制预览包应返回 `application/octet-stream`。每份索引和预览包都会核对字节数及 SHA-256。`--map-data` 核对三代 App 清单与全部下载项，包括到访增量，已有校验结果会复用。

```sh
node scripts/verify-host.mjs https://assets.sxxw.site/ --all --boundaries --resources --map-data
```
