"""Publish the visit catalog as a verified page delta against the unchanged v2 boundary archive."""

import argparse
from contextlib import closing
import gzip
import hashlib
import json
import os
from pathlib import Path
import runpy
import sqlite3
import struct
import tempfile
import zlib

# Reuse the website's restore and integrity checks for the three original archives.
guide = runpy.run_path(str(Path(__file__).with_name("city-guide.py")))
require = guide["require"]
digest = guide["digest"]
ROOT = guide["PUBLIC"]
MAIN = "CityBoundaries.sqlite"
V2 = ROOT / "map-data/manifest-v2.json"
V3 = V2.with_name("manifest-v3.json")
PAGE = 4096
RECORD = struct.Struct("<I4096s")
MAX_PATCH = 32 * 1024**2
MAX_PART = guide["PART_LIMIT"]


def entry(manifest, name):
    row, = (file for file in manifest["files"] if file["name"] == name)
    return row


def make_patch(base, target):
    require(target.stat().st_size >= base.stat().st_size and target.stat().st_size % PAGE == 0, "主库文件大小无效")
    changes = bytearray()
    with base.open("rb") as before, target.open("rb") as after:
        for index, page in enumerate(iter(lambda: after.read(PAGE), b"")):
            if page != before.read(PAGE):
                changes.extend(RECORD.pack(index, page))
                require(len(changes) <= MAX_PATCH, "变更超过 32 MiB，请先更新基础分片")
    require(changes, "缺少到访索引变更")
    return gzip.compress(changes, compresslevel=9, mtime=0)


def apply_patch(base, packed, size):
    """Patch only the temporary restored copy. No page may occur twice or extend past the end."""
    start = base.stat().st_size
    require(start % PAGE == size % PAGE == 0 and start <= size <= 256 * 1024**2, "主库页数无效")
    require(0 < len(packed) <= MAX_PART, "到访增量超过单片限制")
    stream = zlib.decompressobj(31)
    data = stream.decompress(packed, MAX_PATCH + 1)
    require(stream.eof and not stream.unused_data and not stream.unconsumed_tail
            and 0 < len(data) <= MAX_PATCH and len(data) % RECORD.size == 0, "到访增量压缩流或页长度无效")
    last = -1
    pages = start // PAGE
    with base.open("r+b") as db:
        for index, page in RECORD.iter_unpack(data):
            require(last < index <= pages and index < size // PAGE, f"增量页号无效 {index}")
            db.seek(index * PAGE)
            db.write(page)
            if index == pages:
                pages += 1
            last = index
    require(base.stat().st_size == size, "到访增量遗漏新增页")


def check_rows(db, targets, atlas):
    require(db.execute("PRAGMA quick_check(1)").fetchone() == ("ok",), "含到访索引的主库损坏")
    require(db.execute("PRAGMA page_size").fetchone() == (PAGE,), "主库页大小错误")
    require(db.execute("SELECT count(*) FROM visit_cities").fetchone() == (len(targets),), "到访表记录数不符")
    missing = targets.copy()
    for key, cc, name, province, lat, lon, tz in db.execute(
            "SELECT visitID, cc, name, province, lat, lon, tz FROM visit_cities"):
        require(key in missing and key in atlas, f"重复或未收录的到访编号 {key}")
        missing.remove(key)
        row = atlas[key]
        domestic = row["cc"] in ("CN", "TW", "HK", "MO")
        expected = (
            "CN" if row["cc"] == "TW" else row["cc"],
            row["name"] if domestic or row.get("boundaryUnit") else row.get("original") or row["en"],
            row.get("province") if domestic and row.get("province") != row.get("fullName") else row.get("areaEN"),
            row.get("mapLat", row["lat"]), row.get("mapLon", row["lon"]), row["tz"]
        )
        require(name and tz and (cc, name, province, lat, lon, tz) == expected, f"到访资料与目录不符 {key}")
    require(not missing, "到访表缺少行政区编号")


def boundary_ids(db):
    ids = {row[0] for row in db.execute(
        "SELECT DISTINCT COALESCE(visitID,atlasID) FROM areas "
        "WHERE administrative=1 AND COALESCE(visitID,atlasID)<>''")}
    require(ids and ids == {row[0] for row in db.execute("SELECT DISTINCT visitID FROM paint")},
            "行政区与点亮区域到访编号不一致")
    return ids


def restore(manifest, folder):
    batch, databases = guide["boundary_release"]()
    require(batch == manifest["boundaryApplicationId"], "边界库批次不符")
    targets = {}
    seen = set()
    for database in databases:
        name = database["name"]
        file = entry(manifest, name)
        parts = [dict(path="boundaries/" + part["path"], bytes=part["bytes"], sha256=part["sha256"])
                 for part in database["parts"]]
        require(file["parts"] == parts and file["encoding"] == "gzip" and file["sha256"] == database["sha256"]
                and 0 < file["bytes"] == database["bytes"] <= 256 * 1024**2, f"v2 分片信息不符 {name}")
        path = guide["restore_boundary"](database, folder)
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            require(db.execute("PRAGMA application_id").fetchone() == (batch,), name)
            ids = boundary_ids(db)
            require(ids.isdisjoint(seen), f"边界库之间到访编号重复 {name}")
            targets[name] = ids
            seen.update(ids)
    return seen, targets[MAIN]


def part_for(data):
    checksum = digest(data)
    return dict(path=f"map-data/archives/CityBoundaries-{checksum[:24]}.visits.gz",
                bytes=len(data), sha256=checksum)


def publish(part, data, text):
    path = ROOT / part["path"]
    with tempfile.TemporaryDirectory(dir=V3.parent) as tmp:
        stage = Path(tmp) / path.name
        stage.write_bytes(data)
        try:
            os.link(stage, path)
        except FileExistsError:
            require(path.read_bytes() == data, f"禁止覆盖历史下载 {path.name}")
        manifest = Path(tmp) / V3.name
        manifest.write_text(text, encoding="utf-8")
        manifest.replace(V3)


def prepare(source, revision, folder):
    previous = guide["read_manifest"](V3) if V3.exists() else None
    manifest = guide["read_manifest"](V2)
    if source is None:
        require(previous and V3.stat().st_size <= 128 * 1024, "缺少或超出大小限制的 v3 清单")
        revision = previous["revision"]
    require(type(revision) is int and manifest["revision"] < revision <= 0x7fffffff, "请递增 v3 清单版本")
    targets, main_ids = restore(manifest, folder)
    base = folder / MAIN
    file = entry(manifest, MAIN)
    if source is None:
        candidate = entry(previous, MAIN)
        part = candidate["visitIndex"]["part"]
        require(isinstance(part["sha256"], str) and guide["SHA256"].fullmatch(part["sha256"]) and
                part["path"] == f"map-data/archives/CityBoundaries-{part['sha256'][:24]}.visits.gz", "到访增量路径无效")
        path = ROOT / part["path"]
        require(0 < path.stat().st_size == part["bytes"] <= MAX_PART, "到访增量长度错误")
        packed = path.read_bytes()
        require(part == part_for(packed), "到访增量摘要错误")
        size, checksum = candidate["bytes"], candidate["sha256"]
    else:
        target = source / MAIN
        size = target.stat().st_size
        packed = make_patch(base, target)
        with target.open("rb") as stream:
            checksum = file_digest(stream)
        for item in manifest["files"]:
            if item["name"] != MAIN:
                with (source / item["name"]).open("rb") as stream:
                    guide["verified_stream"](stream, item["bytes"], item["sha256"], item["name"])
    require(type(size) is int, "新版主库长度无效")
    apply_patch(base, packed, size)
    with base.open("rb") as stream:
        guide["verified_stream"](stream, size, checksum, MAIN)
    atlas = guide["resource_entry"]()
    require(atlas["originalSha256"] == entry(manifest, "GlobeAtlas.json")["sha256"], "图鉴批次不符")
    with closing(sqlite3.connect(base.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        require(db.execute("PRAGMA application_id").fetchone() == (manifest["boundaryApplicationId"],)
                and db.execute("PRAGMA user_version").fetchone() == (2,), "主库版本改变")
        require(boundary_ids(db) == main_ids, "到访增量改变了主库行政区编号")
        check_rows(db, targets, guide["read_atlas"](atlas, None))
    part = part_for(packed)
    file["visitIndex"] = dict(baseBytes=file["bytes"], baseSha256=file["sha256"], rows=len(targets), part=part)
    file.update(bytes=size, sha256=checksum)
    manifest["revision"] = revision
    text = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    files = manifest["files"]
    require(len(text.encode()) <= 128 * 1024 and sum(row["bytes"] for row in files) <= 512 * 1024**2
            and sum(p["bytes"] for row in files for p in row["parts"]) + len(packed) <= 384 * 1024**2,
            "资源包或清单过大")
    if source is None or (previous and revision <= previous["revision"]):
        require(previous == manifest, "v3 清单内容不符或未递增版本")
    else:
        publish(part, packed, text)
    print(f"地图清单第 {revision} 版，已核对 {len(targets)} 个到访城市，增量 {len(packed)} 字节，主库 {size} 字节")


def file_digest(stream):
    checksum = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        checksum.update(block)
    return checksum.hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--source", type=Path, help="TimeTrails SupportFiles directory including visit_cities")
    mode.add_argument("--check", action="store_true")
    parser.add_argument("--revision", type=int)
    args = parser.parse_args()
    if args.check == (args.revision is not None):
        parser.error("supply --revision with --source only")
    with tempfile.TemporaryDirectory(prefix="sxxw-visit-index-") as tmp:
        prepare(args.source, args.revision, Path(tmp))
