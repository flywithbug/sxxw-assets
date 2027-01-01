# 城市图鉴、行政边界与点亮区域

本次核对使用 [城市图鉴清单](../public/timetrails/city-guide/manifest.json) 绑定的图鉴和三份 SQLite。三库的 `application_id` 均为 `1437927349`，`user_version` 均为 `2`。以下数量仅适用于这一批资源。

**网页主目录的 68,845 个城市和行政区各有一组唯一的边界面。** 一个城市可以跨多个岛屿或包含多个区县。按库名和面编号核对，61,858 个条目各有一个面，6,987 个条目各有多个面。父市和下辖县可以共享部分面。

## 89,633 个目录条目如何对应地图

| 图鉴条目 | 数量 | 关联方式 | 地图展示 |
| --- | ---: | --- | --- |
| 有同 ID 行政面的城市和行政区 | 68,806 | `GlobeAtlas.key = areas.atlasID` | 取回同 ID 的所有行政面。中国地级行政区同时显示下辖区县 |
| 仅由下辖区县组成的上级行政区 | 39 | `counties.parentAtlasID` 经 `atlas_areas` 视图关联 | 展示 30 个自治州、6 个地区和 3 个盟的范围，共覆盖 322 个区县 |
| 归属其他行政区的地名 | 20,754 | 地图代表点落入唯一、同国家或地区代码的目标 | 标出原地名位置，并高亮所属行政区。共涉及 11,437 个目标 |
| 待核实 | 34 | 21 个位置未覆盖、8 个存在冲突、5 个地区代码不一致 | 显示原因及坐标，保留原始地名 |

原先的 20,827 条“未匹配”只表示找不到同 ID 的行政面，等于上表后三行的合计。当前可查看自身或所属行政区的条目共 89,599 条，占 99.96%。这是图鉴条目的覆盖率，不能推算任意轨迹点的命中率。

在本地站点打开 [城市与行政区](http://127.0.0.1:4173/downloads.html#city-directory)、[地名归属](http://127.0.0.1:4173/downloads.html?match=shared#city-directory) 或 [待核实条目](http://127.0.0.1:4173/downloads.html?match=unmatched#city-directory)。输入完整目录 ID 能直接定位唯一记录。筛选器中的数字统计整个地理分组，顶部各列表的数字跟随筛选和搜索更新。

## 看范围、查归属、算点亮

| 场景 | 使用的字段 | 一个例子 |
| --- | --- | --- |
| 查看本级范围 | `areas.atlasID`、`rings` 和 `bounds` | [万州](http://127.0.0.1:4173/downloads.html?q=12358576#city-directory)有自己的区界，目录编号为 `12358576` |
| 查看整个地级行政区 | `atlas_areas` 关联本级和下级，重复的面只取一次 | [杭州](http://127.0.0.1:4173/downloads.html?region=CN&area=浙江省&locality=1808926#city-directory)由同 ID 的 10 个面扩展到 13 个面。[兴安盟](http://127.0.0.1:4173/downloads.html?q=cn-152200#city-directory)由 6 个下辖区县的面组成 |
| 地名查所属区域 | `mapLat/mapLon`，无图示坐标时用 `lat/lon` | [曼哈顿](http://127.0.0.1:4173/downloads.html?match=shared&q=5125771#city-directory)指向纽约，[浦阳](http://127.0.0.1:4173/downloads.html?match=shared&q=1798425#city-directory)指向浦江县。地图分别高亮纽约和浦江县，并保留原地名的坐标点 |
| App 统计和绘制 | 原始 WGS84 轨迹或照片坐标落面，以 `COALESCE(visitID, atlasID)` 去重，按 `paint.visitID` 取图形 | 万州点亮归重庆 `1814906`，浦东归上海。查看整个杭州市域不代表下辖独立县市同时点亮 |

**68,845 个网页行政区与 68,794 个独立点亮目标相差 51。** 其中 12 个区有自己的行政面，统计时并入上级市。另外 39 个上级行政区按下辖区县展示范围，点亮时保留下辖单位。这 68,794 个点亮 ID 均可查到图鉴记录，并在对应的边界库中找到可绘制数据。

生成网页归属索引时，先查三库的 RTree，再判断点是否在多边形内，排除孔洞。只比较行政面和冲突遮罩，取最高优先级。压线、空目标或同级结果冲突时停止匹配。图鉴还要核对国家或地区代码。App 判定实际到访时用用户的真实坐标，独立于网页生成的归属索引。

省、州、市、郡筛选用于浏览。中国按区县代码和上级编号分组。美国按代表点所在的同州郡或同级单位分组，跨郡城市仍保留自己的市界。[洛杉矶郡](http://127.0.0.1:4173/downloads.html?region=US&area=California&locality=us-county-06037&match=all#city-directory)分组有 128 条，洛杉矶市和洛杉矶郡可分别查看。无法确认郡的 318 个美国条目保留在州内。

## 为什么有三份 SQLite

三库共同构成一套边界。TimeTrails 生成器先统一处理不同图层的覆盖、冲突和绘制范围，再把同一目标的关联数据放到同一个文件。主库同时包含原有全球图层和中国区县信息。

| SQLite 文件 | 原始 MiB | gzip MiB | 资源分片 | 同 ID 行政区 | 独立点亮 ID |
| --- | ---: | ---: | ---: | ---: | ---: |
| `CityBoundaries.sqlite` | 92.28 | 63.32 | 3 | 37,441 | 37,429 |
| `CityBoundaries-US.sqlite` | 28.62 | 18.40 | 1 | 22,548 | 22,548 |
| `CityBoundaries-World.sqlite` | 43.57 | 29.12 | 2 | 8,817 | 8,817 |
| 合计 | 164.48 | 110.83 | 6 | 68,806 | 68,794 |

- TimeTrails 的 `abc904f6` 中只有一个 94.15 MiB 的主库。扩充全球区县的 `01afa2ad` 新增美国库和境外补充库。提交记录没有说明拆库的唯一动机。
- 目前各文件均可作为普通 Git 文件保存。合并后的单文件会超出 GitHub 普通 Git 的 100 MiB 限制。[GitHub 大文件说明](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)
- App 通过 `ATTACH DATABASE` 只读挂接两份补充库，使用同一连接和 `UNION ALL` 汇总候选。正式资源缺库或版本不一致时会停止判定。网页按已知的目标库按需加载，从图鉴打开美国城市只需下载美国库。
- 资源库将各库分别压成 gzip 流，再按每片最多 24 MiB 存放。浏览器按库合并分片，解压得到对应的 SQLite。即使改用单库，下载仍需要分片。物理合库不会为没有独立市界的地名增加轮廓。

### 单库实测

对这批文件使用临时副本合库，重建空间索引并执行 `VACUUM`。149,267 条多边形记录和 68,794 个点亮 ID 均保留。来源表中一条完全相同的署名去重，保留 182 条唯一记录。完整性、外键、空间索引及表数据比对通过。

| 方式 | SQLite 合计 | gzip 级别 6 | 每片最多 24 MiB |
| --- | ---: | ---: | ---: |
| 现有三库 | 172,466,176 字节 | 116,217,206 字节 | 6 片 |
| 临时单库 | 172,347,392 字节 | 116,126,171 字节 | 5 片 |

合库只节省 116 KiB 存储和约 89 KiB 下载量。网页按现有方式打开美国城市，分库只下载 18.40 MiB，单库需要下载 110.75 MiB。保留三库有利于按需预览。若以后决定统一为单库，还需同步调整生成器、App 的打开逻辑、分发清单和网页加载逻辑。此试验没有变更源库，也没有对比 App 查询性能。

## 如何复核

[生成脚本](../scripts/city-guide.py) 从同一批资源生成三份索引。`index` 保存直接边界和点亮编号，`subdivisions` 保存中美分级关系，`coverage` 保存合并范围、代表点归属和待核实原因。[图鉴查询](../public/city-catalog.js) 与 [地图查询](../public/boundary-geometry.js) 分别负责目录筛选和读出具体行政面。

在资源库根目录运行下面三条命令，分别复算关联、验证几何规则以及检查每个分页条目的分类和地图目标。

```sh
python3 scripts/city-guide.py --check
python3 -B scripts/test_city_guide.py
node scripts/test-city-catalog.mjs
```

TimeTrails 源码可从 `comm/city_icons/boundaries/supplement.py` 的 `partition`、`CityBoundaryLookup.swift` 的 `resolveRegion` 和 `forEachPaint`、`CityVisitResolver.swift` 的 `key(for:forAddress:)` 以及 `CityLightGeometry.swift` 的地图绘制入口核对。各地未覆盖和冲突的复核依据见同仓库 `comm/city_icons/boundaries/point_exceptions.tsv`。
