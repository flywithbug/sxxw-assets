# 城市图鉴的境外分区预览

[分区清单](../public/timetrails/city-guide/districts.json)收录 9 座城市、215 个分区、441 个多边形。预览使用 TimeTrails 同城拼图的分区范围，保留离岛和内孔。东京仅含 23 个特别区，纽约采用五区陆地，大伦敦包含 32 个自治市与伦敦金融城。分区图层仅供查看，城市图鉴 ID、到访归属和大陆行政层级保持原样。

| 城市 | 图鉴父 ID | 分区数 | 可直接高亮的子地名数 |
| --- | --- | ---: | ---: |
| 纽约 | 5128581 | 5 | 5 |
| 伦敦 | 2643743 | 33 | 12 |
| 东京 | 1850147 | 23 | 6 |
| 大阪 | 1853909 | 24 | 0 |
| 首尔 | 1835848 | 25 | 0 |
| 曼谷 | 1609350 | 50 | 0 |
| 巴黎 | 2988507 | 20 | 0 |
| 柏林 | 2950159 | 12 | 0 |
| 维也纳 | 2761369 | 23 | 0 |

## 映射和校验

父城取自 `CityPuzzleDistricts.sqlite` 的 `cities.cityID`。子地名仅采用[生成器中的已核对清单](../scripts/city-districts.py)。每个图鉴代表点都须在同一父城、同一国家和一级行政区，且唯一落入所选分区。边线、跨区、同名异地和图鉴以外的条目均不自动绑定。

- 纽约按 NYC 官方 `borocode` 依次关联曼哈顿 `5125771`、布朗克斯 `5110266`、布鲁克林 `5110302`、皇后区 `5133273`、史泰登岛 `5139568`。五区共享纽约市的到访编号。堪萨斯州和伊利诺伊州的两个同名曼哈顿均不在内。
- 伦敦、东京额外比对同城拼图库的 `owners` 归属、原始分区名和 TimeTrails 仓库 `comm/city_icons/boundaries/puzzles/audit.tsv` 中原区面重叠最多的 `max_district`。伦敦 Harrow 使用已核对的行政区编号 `adm-gb-9080712b85229688010924`，保留镇和社区的原有图鉴关系。
- 其余六城提供整城分区。地名位于某个区内或与区同名，均不足以确认两者范围相同。例如曼谷的图鉴包含同名行政驻地，故未将驻地自动绑定为整个区。

每个城市独占一个 `data/districts-<SHA-256 前 24 位>.bin`。清单的 `byId` 将图鉴 ID 映射为 `[包序号, 分区代码, 父城中文名]`，父城的分区代码为空。通过同一序号读取 `packs` 和 `credits`。包的前四字节为小端无符号整数，表示后续 UTF-8 JSON 头的字节数。头中每个多边形记录为 `[父城图鉴 ID, 分区代码, 显示名, "", rings 字节数]`。其后依次附上原库 WGS84 的 E6 差分坐标数据。显示名优先采用源库中文，其次是英文、当地名称。

## 生成与回归

输入目录包含 `GlobeAtlas.json` 和 `CityPuzzleDistricts.sqlite`。当前拼图库的 `user_version` 为 1，`application_id` 为 1252463466。用 Python 标准库即可生成和检查。后两条命令只读本站资源，可在 CI 中独立执行。

```sh
python3 scripts/city-districts.py --source ../TimeTrails/TimeTrails/TimeTrails/SupportFiles
python3 scripts/city-districts.py --check
python3 -B -m unittest discover -s scripts -p 'test_city_districts.py'
```

更新源库时先复核区号、父城、代表点及来源，保留旧的散列文件。源库的应用编号未包含署名，生成器另按城市顺序校验 `credits` 的 UTF-8 紧凑 JSON 摘要。上游署名更新时需同时核对 `CREDITS_SHA256`。

## 来源与署名

分区来自 TimeTrails，本站按城拆包，保留原始多边形。各包的完整原文署名和许可网址见[清单的 credits](../public/timetrails/city-guide/districts.json)，与可下载的机器可读分区包一同提供。

- 纽约采用 [NYC Department of City Planning, Borough Boundaries](https://data.cityofnewyork.us/d/gthc-hcne)，已按海岸线裁剪。[NYC Open Data 使用条款](https://www.nyc.gov/home/terms-of-use.page)
- 伦敦采用 Local Authority Districts (December 2025), UK BFE。Source: Office for National Statistics licensed under the [Open Government Licence v.3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). Contains OS data © Crown copyright and database right 2026.
- 东京与大阪采用日本国土交通省[国土数値情報（行政区域データ）](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html) 2026 年 1 月 1 日版，2026 年 12 月 28 日取得，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。按 [e-Stat 地域代码](https://www.e-stat.go.jp/municipalities/cities/areacode)复核。TimeTrails 提取、转换、合并各区边界，微调东京共边并补充中英文。
- 首尔和曼谷采用 [Overture Maps Foundation, Divisions 2026-12-16.0](https://docs.overturemaps.org/attribution/#divisions)，由 TimeTrails 提取和补充名称，派生数据采用 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)。首尔分区来自 [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)。曼谷采用 [geoBoundaries gbOpen THA-ADM2-78962969](https://www.geoboundaries.org/api/current/gbOpen/THA/ADM2/)，[Runfola 等](https://doi.org/10.1371/journal.pone.0231866)，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。原始数据来自 [Royal Thai Survey Department、OCHA ROAP，2019](https://data.humdata.org/dataset/thailand-administrative-boundaries)，[CC BY 3.0 IGO](https://creativecommons.org/licenses/by/3.0/igo/)。
- 巴黎采用 [IGN — ADMIN EXPRESS COG 2026](https://geoservices.ign.fr/adminexpress)，[Licence Ouverte 2.0](https://www.data.gouv.fr/pages/legal/licences/etalab-2-0)。
- 柏林采用 Geoportal Berlin — ALKIS Berlin Bezirke，Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen Berlin，[Datenlizenz Deutschland – Zero – Version 2.0](https://www.govdata.de/dl-de/zero-2-0)。
- 维也纳采用 Datenquelle: Stadt Wien – data.wien.gv.at，[Bezirksgrenzen Wien (2026-11-26)](https://www.data.gv.at/datasets/2ee6b8bf-6292-413c-bb8b-bd22dbb2ad4b)，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。TimeTrails 已校正相邻分区的微小接边差异。
