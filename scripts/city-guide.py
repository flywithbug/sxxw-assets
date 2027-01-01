"""Build exact boundary links and separate browsing groups for the city guide."""

import argparse
from collections import defaultdict
from contextlib import closing, ExitStack
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile


PUBLIC = Path(__file__).resolve().parents[1] / "public" / "timetrails"
GUIDE = PUBLIC / "city-guide"
DATABASES = ("CityBoundaries.sqlite", "CityBoundaries-US.sqlite", "CityBoundaries-World.sqlite")
CHUNK_BYTES = 1024 * 1024
ASSET_LIMIT = 25 * CHUNK_BYTES
PART_LIMIT = 24 * CHUNK_BYTES
PREVIEW_TARGET = 512 * 1024
PREVIEW_LIMIT = 2 * CHUNK_BYTES
SHA256 = re.compile(r"[a-f0-9]{64}")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_manifest(path):
    manifest = json.loads(path.read_bytes())
    require(manifest["schemaVersion"] == 1, f"清单版本不兼容：{path.name}")
    return manifest


def verified_stream(source, expected_size, expected_sha, label, output=None):
    checksum = hashlib.sha256()
    size = 0
    for chunk in iter(lambda: source.read(CHUNK_BYTES), b""):
        size += len(chunk)
        require(size <= expected_size, f"内容大于清单记录：{label}")
        checksum.update(chunk)
        if output is not None:
            output.write(chunk)
    require(size == expected_size and checksum.hexdigest() == expected_sha,
            f"文件大小或 SHA-256 不符：{label}")


def resource_entry():
    manifest = read_manifest(PUBLIC / "resources" / "manifest.json")
    atlas, = [
        entry for collection in manifest["collections"] if collection["id"] == "globe"
        for entry in collection["items"] if entry["name"] == "GlobeAtlas.json"
    ]
    require(atlas["encoding"] == "gzip" and SHA256.fullmatch(atlas["sha256"])
            and SHA256.fullmatch(atlas["originalSha256"]), "城市图鉴清单缺少归档或校验信息")
    archive = f"GlobeAtlas-{atlas['sha256'][:24]}.json.gz"
    require(atlas["path"] in (f"archives/{archive}", f"files/{archive}"), "城市图鉴归档路径无效")
    return atlas


def boundary_release():
    manifest = read_manifest(PUBLIC / "boundaries" / "manifest.json")
    require(manifest["sqliteSchemaVersion"] == 2 and manifest["compression"] == "gzip"
            and manifest["maxPartBytes"] == PART_LIMIT and manifest["applicationId"] > 0,
            "边界库清单格式或版本不符")
    databases = manifest["databases"]
    require(tuple(entry["name"] for entry in databases) == DATABASES, "边界库清单顺序不符")
    for entry in databases:
        require(SHA256.fullmatch(entry["sha256"]), f"边界库清单缺少 SHA-256：{entry['name']}")
    return manifest["applicationId"], databases


def read_atlas(entry, source):
    if source is None:
        compressed = (PUBLIC / "resources" / entry["path"]).read_bytes()
        require(len(compressed) == entry["bytes"] and digest(compressed) == entry["sha256"],
                "城市图鉴归档与发布清单不一致")
        data = gzip.decompress(compressed)
    else:
        data = (source / "GlobeAtlas.json").read_bytes()
    require(len(data) == entry["originalBytes"] and digest(data) == entry["originalSha256"],
            "城市图鉴原文件与发布清单不一致")

    rows = json.loads(data)
    atlas = {row["key"]: row for row in rows}
    require(atlas and len(atlas) == len(rows) and all(isinstance(key, str) and key for key in atlas),
            "城市图鉴存在缺失或重复的编号")
    return atlas


def restore_boundary(entry, folder):
    name = entry["name"]
    root = PUBLIC / "boundaries"
    parts = entry["parts"]
    expected = entry["compressedBytes"]
    require(expected > 0 and len(parts) == (expected + PART_LIMIT - 1) // PART_LIMIT,
            f"边界库分片数不符：{name}")
    archive_dir = Path(parts[0]["path"]).parent.as_posix()
    require(re.fullmatch(r"(?:archives|parts)/[a-f0-9]{24}", archive_dir),
            f"边界库归档路径无效：{name}")

    filename = folder / name
    with tempfile.TemporaryFile(dir=folder) as assembled:
        for index, part in enumerate(parts):
            expected_path = f"{archive_dir}/{name}.gz.part-{index + 1:02d}"
            expected_bytes = min(PART_LIMIT, expected - index * PART_LIMIT)
            require(part["path"] == expected_path and part["bytes"] == expected_bytes,
                    f"边界库分片路径或大小不符：{name}")
            with (root / expected_path).open("rb") as stream:
                verified_stream(stream, expected_bytes, part["sha256"], expected_path, assembled)
        assembled.seek(0)
        verified_stream(assembled, expected, entry["compressedSha256"], name + ".gz")
        assembled.seek(0)
        with gzip.GzipFile(fileobj=assembled, mode="rb") as stream, filename.open("wb") as output:
            verified_stream(stream, entry["bytes"], entry["sha256"], name, output)
    return filename


def chinese_parents(db, atlas):
    cities = {key: row for key, row in atlas.items() if row["cc"] == "CN"}
    by_code = dict(db.execute("SELECT code, parentAtlasID FROM counties"))
    by_id = defaultdict(set)
    for key, parent in db.execute("""
        SELECT a.atlasID, c.parentAtlasID FROM areas a JOIN counties c ON c.code = a.countyCode
        WHERE a.administrative = 1 AND a.atlasID <> ''
    """):
        by_id[key].add(parent)

    parents = {}
    for key, row in cities.items():
        code = row.get("countyCode") or row.get("adminCode") or ""
        if re.fullmatch(r"[0-9]{6}", code):
            parent = by_code.get(code)
        elif len(by_id[key]) == 1:
            parent, = by_id[key]
        else:
            continue
        province = row.get("province")
        if parent in cities and parent != key and province and province == cities[parent].get("province"):
            parents[key] = parent
    return parents


def prefecture_boundaries(db, atlas, unmatched):
    """Use the full set of county faces, not the single county at a prefecture's center."""
    expected = defaultdict(set)
    for parent, code, child in db.execute("SELECT parentAtlasID, code, atlasID FROM counties"):
        if parent in unmatched and atlas[parent]["cc"] == "CN":
            expected[parent].add((code, child))
    actual = defaultdict(set)
    for parent, code, child in db.execute("""
        SELECT x.atlasID, a.countyCode, a.atlasID FROM atlas_areas x JOIN areas a ON a.id = x.areaID
        WHERE a.administrative = 1 AND a.atlasID <> '' AND COALESCE(a.visitID, a.atlasID) <> ''
    """):
        if parent in expected:
            actual[parent].add((code, child))
    return {parent for parent, children in expected.items() if actual[parent] == children}


def polygon_edges(blob):
    """Decode each ring's ZigZag deltas in integer millionths of a degree."""
    stream = iter(blob)

    def unsigned():
        value = 0
        for shift in range(0, 35, 7):
            byte = next(stream, None)
            if byte is None:
                break
            value |= (byte & 127) << shift
            if byte < 128:
                return value
        raise ValueError("边界坐标编码无效")

    edges = []
    rings = unsigned()
    require(rings > 0, "边界缺少外环")
    for _ in range(rings):
        count = unsigned()
        require(count >= 3, "边界环缺少顶点")
        x = y = 0
        for i in range(count):
            dx, dy = unsigned(), unsigned()
            nx = x + ((dx >> 1) ^ -(dx & 1))
            ny = y + ((dy >> 1) ^ -(dy & 1))
            require(abs(nx) <= 180_000_000 and abs(ny) <= 90_000_000, "边界坐标超出范围")
            if i == 0:
                x0, y0 = nx, ny
            else:
                edges.append((x, y, nx, ny))
            x, y = nx, ny
        edges.append((x, y, x0, y0))
    require(next(stream, None) is None, "边界含多余数据")
    return edges


def contains(edges, x, y):
    """Even-odd rule across the shell and holes. Return None on any edge."""
    inside = False
    for ax, ay, bx, by in edges:
        if (ay < y and by < y) or (ay > y and by > y) or (ax < x and bx < x):
            continue
        cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax)
        if cross == 0 and min(ax, bx) <= x:
            return None
        if (ay > y) != (by > y) and (cross > 0) == (by > ay):
            inside = not inside
    return inside


def representative_points(db, atlas, keys):
    """Group candidate points by RTree box to avoid decoding polygons for every point."""
    points = defaultdict(list)
    for key in keys:
        row = atlas[key]
        x = round(row.get("mapLon", row["lon"]) * 1_000_000)
        y = round(row.get("mapLat", row["lat"]) * 1_000_000)
        for area_id, in db.execute("""
            SELECT id FROM bounds WHERE minX <= ?1 AND maxX >= ?1 AND minY <= ?2 AND maxY >= ?2
        """, (x, y)):
            points[area_id].append((key, x, y))
    return points


def append_hits(db, atlas, unmatched, hits, us_places=()):
    # The same US county can serve as a browsing group and a lower-priority map target.
    points = representative_points(db, atlas, unmatched)
    extra = representative_points(db, atlas, set(us_places) - unmatched)
    counties = defaultdict(set)
    for area_id, layer, area, visit, priority, code, blob in db.execute("""
        SELECT id, layer, atlasID, COALESCE(visitID, atlasID), priority, countyCode, rings
        FROM areas WHERE administrative = 1
    """):
        candidates = points.get(area_id, [])
        if layer == "US-county":
            candidates.extend(extra.get(area_id, ()))
        if not candidates:
            continue
        edges = polygon_edges(blob)
        for key, x, y in candidates:
            hit = contains(edges, x, y)
            if hit is False:
                continue
            if layer == "US-county" and key in us_places:
                counties[key].add(area if hit else None)
            if key in unmatched:
                # An edge or empty ID blocks fallback to lower-priority administrative faces.
                hits[key].append((priority, (visit, code) if hit and visit else None))
    return counties


def us_counties(matches, atlas):
    parents = {}
    for key, candidates in matches.items():
        if len(candidates) != 1 or None in candidates:
            continue
        county, = candidates
        state = atlas[key].get("areaEN")
        if (county in atlas and re.fullmatch(r"us-county-[0-9]{5}", county) and
                atlas[county]["cc"] == "US" and state and atlas[county].get("areaEN") == state):
            parents[key] = county
    return parents


def map_coverage(atlas, unmatched, parents, hits):
    targets, problems = {}, {}
    for key in unmatched - parents:
        candidates = hits.get(key)
        if not candidates:
            problems[key] = "uncovered"
            continue
        priority = max(rank for rank, _ in candidates)
        winners = {value for rank, value in candidates if rank == priority}
        if len(winners) != 1 or None in winners:
            problems[key] = "ambiguous"
            continue
        (visit, _), = winners
        if atlas[visit]["cc"] != atlas[key]["cc"]:
            problems[key] = "region"
        else:
            targets[key] = visit
    return {"targets": targets, "problems": problems, "parents": sorted(parents)}


def append_links(links, atlas, db, database_index):
    pairs = db.execute("""
        SELECT DISTINCT atlasID, COALESCE(visitID, atlasID)
        FROM areas
        WHERE administrative = 1 AND atlasID <> '' AND COALESCE(visitID, atlasID) <> ''
    """)
    for atlas_id, visit_id in pairs:
        if atlas_id in atlas and visit_id in atlas:
            links.setdefault(atlas_id, set()).add((database_index, visit_id))


def verify_directory_shapes(db, expected):
    """Each directory region must resolve to its own nonempty set of drawable faces."""
    shapes = defaultdict(set)
    for key, face in db.execute("""
        SELECT x.atlasID, a.id FROM atlas_areas x
        JOIN areas a ON a.id = x.areaID JOIN bounds b ON b.id = a.id
        WHERE a.administrative = 1 AND COALESCE(a.visitID, a.atlasID) <> '' AND length(a.rings) > 0
    """):
        shapes[key].add(face)
    require(shapes.keys() == expected, "图鉴与地图的行政区编号不一致")
    require(len({frozenset(ids) for ids in shapes.values()}) == len(expected),
            "不同的行政区编号使用了同一组边界面")


def verify_paint(db, links, database_index):
    expected = {visit for entries in links.values() for index, visit in entries if index == database_index}
    painted = set()
    for visit, valid in db.execute("""
        SELECT visitID, MIN(COALESCE(length(rings), 0)) FROM paint GROUP BY visitID
    """):
        require(valid > 0 and links.get(visit) == {(database_index, visit)},
                f"点亮区域未唯一关联至同库可绘制的行政面：{visit}")
        painted.add(visit)
    require(painted == expected, f"点亮区域与行政边界编号不一致：{DATABASES[database_index]}")


def add_file(files, name, extension, data):
    checksum = digest(data)
    path = f"data/{name}-{checksum[:24]}.{extension}"
    files[GUIDE / path] = data
    return {"path": path, "bytes": len(data), "sha256": checksum}


def preview_index(connections, atlas, expected, files, target=PREVIEW_TARGET):
    """Keep each county with its parent. A face is copied once, with its original E6 bytes."""
    groups = defaultdict(list)
    for db in connections:
        for key, code, name, parent, rings in db.execute("""
            SELECT a.atlasID, a.countyCode, c.name, c.parentAtlasID, a.rings
            FROM areas a LEFT JOIN counties c ON c.code = a.countyCode
            WHERE a.administrative = 1 AND a.atlasID <> '' AND COALESCE(a.visitID, a.atlasID) <> ''
            ORDER BY a.id
        """):
            require(key in expected and (not parent or parent in expected) and rings,
                    f"预览面缺少有效的图鉴编号或边界：{key}")
            fields = [key, code or "", name or "", parent or "", len(rings)]
            header = json.dumps(fields, ensure_ascii=False, separators=(",", ":")).encode()
            groups[parent or key].append((key, header, rings))

    def order(key):
        row = atlas[key]
        return row["cc"], row.get("areaEN") or row.get("province") or "", key

    packs, by_id = [], {}
    headers, shapes = [], []

    def flush():
        header = b"[" + b",".join(headers) + b"]"
        data = len(header).to_bytes(4, "little") + header + b"".join(shapes)
        require(len(data) <= PREVIEW_LIMIT, "单个城市的预览边界超过 2 MiB")
        packs.append(add_file(files, "outlines", "bin", data))
        headers.clear()
        shapes.clear()

    # Four length bytes and two brackets, minus the final comma counted below.
    size = 5
    for group in sorted(groups, key=order):
        rows = sorted(groups.pop(group), key=lambda row: row[0])
        cost = sum(len(header) + len(rings) + 1 for _, header, rings in rows)
        if headers and size + cost > target:
            flush()
            size = 5
        size += cost
        for key in {row[0] for row in rows} | {group}:
            require(by_id.setdefault(key, len(packs)) == len(packs), f"行政区跨越多个预览包：{key}")
        for _, header, rings in rows:
            headers.append(header)
            shapes.append(rings)
    if headers:
        flush()
    require(by_id.keys() == expected, "预览包与图鉴行政区编号不一致")
    return {"packs": packs, "byId": by_id}


def build_links(atlas, databases, application_id, source, files):
    links = {}
    connections = []
    with tempfile.TemporaryDirectory(prefix="sxxw-city-guide-") as tmp, ExitStack() as stack:
        for index, entry in enumerate(databases):
            if source is None:
                file = restore_boundary(entry, Path(tmp))
            else:
                file = source / entry["name"]
                with file.open("rb") as stream:
                    verified_stream(stream, entry["bytes"], entry["sha256"], entry["name"])
            uri = file.resolve().as_uri() + "?mode=ro&immutable=1"
            db = stack.enter_context(closing(sqlite3.connect(uri, uri=True)))
            require(db.execute("PRAGMA user_version").fetchone() == (2,)
                    and db.execute("PRAGMA application_id").fetchone() == (application_id,),
                    f"边界库数据版本不符：{file.name}")
            connections.append(db)
            append_links(links, atlas, db, index)
        require(links, "图鉴与边界库之间没有匹配的行政区编号")
        require(all(len(targets) == 1 for targets in links.values()), "同一目录编号关联了多个边界库或点亮目标")
        unmatched = atlas.keys() - links.keys()
        parents = prefecture_boundaries(connections[0], atlas, unmatched)
        subdivisions = chinese_parents(connections[0], atlas)
        us_places = {key for key, row in atlas.items() if row["cc"] == "US" and not key.startswith("us-county-")}
        hits = defaultdict(list)
        for index, db in enumerate(connections):
            expected = {key for key, targets in links.items() if next(iter(targets))[0] == index}
            if index == 0:
                expected.update(parents)
            verify_directory_shapes(db, expected)
            verify_paint(db, links, index)
            counties = append_hits(db, atlas, unmatched - parents, hits, us_places if index == 1 else ())
            subdivisions.update(us_counties(counties, atlas))
        coverage = map_coverage(atlas, unmatched, parents, hits)
        previews = preview_index(connections, atlas, links.keys() | parents, files)
    return {key: sorted(matches) for key, matches in links.items()}, subdivisions, coverage, previews


def encode(value, **formatting):
    return (json.dumps(value, ensure_ascii=False, **formatting) + "\n").encode()


def publish(manifest, files):
    (GUIDE / "data").mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=GUIDE, prefix=".index-") as folder:
        for path, data in files.items():
            staged_index = Path(folder) / path.name
            staged_index.write_bytes(data)
            try:
                os.link(staged_index, path)
            except FileExistsError:
                require(path.read_bytes() == data, "已发布的关联索引内容与散列地址不符")
        staged_manifest = Path(folder) / "manifest.json"
        staged_manifest.write_bytes(encode(manifest, indent=2))
        staged_manifest.replace(GUIDE / "manifest.json")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    command = parser.add_mutually_exclusive_group(required=True)
    command.add_argument("--source", type=Path, help="包含 GlobeAtlas.json 与三份边界 SQLite 的目录")
    command.add_argument("--check", action="store_true", help="从发布资源独立复算并校验关联索引")
    options = parser.parse_args()

    atlas = resource_entry()
    application_id, databases = boundary_release()
    rows = read_atlas(atlas, options.source)
    files = {}
    links, subdivisions, coverage, previews = build_links(rows, databases, application_id, options.source, files)
    manifest = {
        "schemaVersion": 1,
        "atlasSha256": atlas["originalSha256"],
        "boundaryApplicationId": application_id,
        "databases": [{"name": entry["name"], "sha256": entry["sha256"]} for entry in databases],
    }
    for field, name, records in (
        ("index", "boundary-links", links),
        ("subdivisions", "subdivisions", subdivisions),
        ("coverage", "coverage", coverage),
        ("previews", "previews", previews),
    ):
        data = encode(records, sort_keys=True, separators=(",", ":"))
        require(len(data) <= ASSET_LIMIT, f"{name} 索引超过 Pages 单文件上限")
        manifest[field] = add_file(files, name, "json", data)

    if options.check:
        require(read_manifest(GUIDE / "manifest.json") == manifest, "城市与边界关联清单与复算结果不符")
        for path, data in files.items():
            require(path.read_bytes() == data, f"{path.name} 与复算结果不符")
    else:
        publish(manifest, files)

    matches = sum(len(targets) for targets in links.values())
    print(f"已校验 {len(rows)} 条城市记录，{len(links)} 个匹配编号，{matches} 条精确关联，"
          f"{len(subdivisions)} 条分级浏览关系，{len(coverage['parents'])} 个上级行政区，"
          f"{len(coverage['targets'])} 个代表点关联，{len(coverage['problems'])} 个仅定位条目，"
          f"{len(previews['byId'])} 个可预览区域，{len(previews['packs'])} 个预览包")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error) as error:
        raise SystemExit(str(error)) from error
