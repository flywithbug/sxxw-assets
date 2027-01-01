"""Build the nine overseas city puzzle layers used by the directory preview."""

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import runpy
import sqlite3
import tempfile


guide = runpy.run_path(str(Path(__file__).with_name("city-guide.py")))
GUIDE = guide["GUIDE"]
require, digest = guide["require"], guide["digest"]
# The source application_id covers district geometry and owners but excludes
# attribution. Check the ordered source notices even in CI without the SQLite.
CREDITS_SHA256 = "d96d084bc0a2a609aa0bbd7aa829d241b2e37a39fbf958544c50f8aecf3c33af"

# cityID -> (credits layer, country, number of districts, reviewed code -> atlasID).
# A point inside a district is insufficient to introduce a new mapping. See docs/city-districts.md.
CITIES = {
    "5128581": ("nyc", "US", 5, {
        "US-NYC-1": "5125771", "US-NYC-2": "5110266", "US-NYC-3": "5110302",
        "US-NYC-4": "5133273", "US-NYC-5": "5139568",
    }),
    "2643743": ("london", "GB", 33, {
        "GB-E09000001": "2643741", "GB-E09000003": "2656295", "GB-E09000004": "2655775",
        "GB-E09000007": "3345437", "GB-E09000008": "2651817", "GB-E09000010": "2649997",
        "GB-E09000015": "adm-gb-9080712b85229688010924", "GB-E09000017": "2646895",
        "GB-E09000018": "2646517", "GB-E09000019": "2646003", "GB-E09000021": "6690829",
        "GB-E09000029": "2636503",
    }),
    "1850147": ("tokyo", "JP", 23, {
        "JP-13102": "13353695", "JP-13103": "13353696", "JP-13111": "8469289",
        "JP-13114": "8715035", "JP-13117": "8469285", "JP-13122": "8469284",
    }),
    "1853909": ("osaka", "JP", 24, {}),
    "1835848": ("seoul", "KR", 25, {}),
    "1609350": ("bangkok", "TH", 50, {}),
    "2988507": ("paris", "FR", 20, {}),
    "2950159": ("berlin", "DE", 12, {}),
    "2761369": ("vienna", "AT", 23, {}),
}


def mappings(atlas):
    result = {}
    for index, (city, (_, cc, _, children)) in enumerate(CITIES.items()):
        parent = atlas[city]
        for code, key in {"": city, **children}.items():
            row = atlas[key]
            require(key not in result and row["cc"] == cc and row["areaEN"] == parent["areaEN"],
                    f"图鉴地名重复或不属于同一地区：{key}")
            result[key] = [index, code, parent["name"]]
    return result


def pack_city(db, city, atlas):
    layer, _, expected, children = CITIES[city]
    require(db.execute("SELECT expected FROM cities WHERE cityID=?", (city,)).fetchone() == (expected,),
            f"拼图城市缺失或区数不符：{city}")
    owners = {key for key, in db.execute("SELECT visitID FROM owners WHERE cityID=?", (city,))}
    require(city in owners, f"拼图城市编号未登记：{city}")
    headers, bodies = [], []
    for code, local, en, zh, rings in db.execute("""
        SELECT c.code, c.name, c.en, c.zh, a.rings FROM counties c
        JOIN areas a ON a.cityID=c.cityID AND a.countyCode=c.code
        WHERE c.cityID=? ORDER BY c.code, a.id
    """, (city,)):
        if code in children:
            key = children[code]
            row = atlas[key]
            # The five NYC boroughs share one city visit ID. In London and Tokyo
            # each reviewed subunit also has its own audited entry in owners.
            require(layer == "nyc" or key in owners, f"原库没有对应的父城记录：{key}")
            require(row["name"] in (local, zh) or row["en"].removeprefix("The ") == en,
                    f"图鉴名称与分区不符：{key} {code}")
        headers.append([city, code, zh or en or local, "", len(rings)])
        bodies.append(rings)
    header = json.dumps(headers, ensure_ascii=False, separators=(",", ":")).encode()
    return len(header).to_bytes(4, "little") + header + b"".join(bodies)


def build(db, atlas, sha):
    require(db.execute("PRAGMA user_version").fetchone() == (1,) and
            db.execute("PRAGMA application_id").fetchone() == (1252463466,),
            "同城拼图库版本已变化，请先复核分区代码、归属和署名")
    credits = {name: credit for layers, credit in db.execute("SELECT layer, attribution FROM credits")
               for name in layers.split(", ")}
    files, packs, labels = {}, [], []
    for city, (layer, *_) in CITIES.items():
        data = pack_city(db, city, atlas)
        packs.append(guide["add_file"](files, "districts", "bin", data))
        labels.append(credits[layer])
    return {"schemaVersion": 1, "atlasSha256": sha, "packs": packs,
            "byId": mappings(atlas), "credits": labels}, files


def verify_pack(data, city, atlas):
    _, cc, expected, children = CITIES[city]
    stop = 4 + int.from_bytes(data[:4], "little")
    require(4 < stop < len(data), f"分区包头长度不符：{city}")
    rows = json.loads(data[4:stop])
    require(isinstance(rows, list), f"分区包头格式不符：{city}")
    points = {key: (round(atlas[key].get("mapLon", atlas[key]["lon"]) * 1_000_000),
                    round(atlas[key].get("mapLat", atlas[key]["lat"]) * 1_000_000))
              for key in (city, *children.values())}
    hits = {key: set() for key in points}
    names = {}
    for parent, code, name, empty, length in rows:
        require(parent == city and empty == "" and isinstance(code, str) and code.startswith(cc + "-") and
                isinstance(name, str) and name.strip() and names.get(code, name) == name and
                type(length) is int and 0 < length <= len(data) - stop, f"分区记录无效：{city} {code}")
        names[code] = name
        edges = guide["polygon_edges"](data[stop:stop + length])
        stop += length
        for key, (x, y) in points.items():
            hit = guide["contains"](edges, x, y)
            require(hit is not None, f"图鉴代表点在分区边线上：{key}")
            if hit:
                hits[key].add(code)

    require(stop == len(data) and len(names) == expected, f"分区长度或总数不符：{city}")
    require(len(hits[city]) == 1, f"父城代表点未落入唯一分区：{city}")
    for code, key in children.items():
        require(hits[key] == {code}, f"图鉴代表点与复核分区不符：{key} {code}")


def verify(manifest, atlas, sha, read_bytes):
    require(manifest["schemaVersion"] == 1 and manifest["atlasSha256"] == sha and
            manifest["byId"] == mappings(atlas), "城市分区清单与图鉴或已复核映射不符")
    require(len(manifest["packs"]) == len(manifest["credits"]) == len(CITIES), "城市包及署名数量不符")
    credits = json.dumps(manifest["credits"], ensure_ascii=False, separators=(",", ":")).encode()
    require(digest(credits) == CREDITS_SHA256, "城市分区来源署名或顺序已变化，请复核")
    for city, entry in zip(CITIES, manifest["packs"]):
        checksum = entry["sha256"]
        require(guide["SHA256"].fullmatch(checksum) and entry["path"] == f"data/districts-{checksum[:24]}.bin",
                f"分区文件路径无效：{city}")
        data = read_bytes(GUIDE / entry["path"])
        require(len(data) == entry["bytes"] <= guide["PREVIEW_LIMIT"] and digest(data) == checksum,
                f"分区文件大小或 SHA-256 不符：{city}")
        verify_pack(data, city, atlas)


def publish(manifest, files):
    (GUIDE / "data").mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=GUIDE, prefix=".districts-") as folder:
        for path, data in files.items():
            staged = Path(folder) / path.name
            staged.write_bytes(data)
            try:
                os.link(staged, path)
            except FileExistsError:
                require(path.read_bytes() == data, f"原有分区包与散列地址不符：{path.name}")
        staged = Path(folder) / "districts.json"
        staged.write_bytes(guide["encode"](manifest, indent=2))
        staged.replace(GUIDE / "districts.json")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    command = parser.add_mutually_exclusive_group(required=True)
    command.add_argument("--source", type=Path, help="含 GlobeAtlas.json 和 CityPuzzleDistricts.sqlite 的目录")
    command.add_argument("--check", action="store_true", help="仅用本站发布产物检查全部映射、分区和坐标")
    args = parser.parse_args()
    entry = guide["resource_entry"]()
    atlas = guide["read_atlas"](entry, args.source)
    sha = entry["originalSha256"]
    if args.check:
        manifest = guide["read_manifest"](GUIDE / "districts.json")
        verify(manifest, atlas, sha, Path.read_bytes)
    else:
        uri = (args.source / "CityPuzzleDistricts.sqlite").resolve().as_uri()
        with closing(sqlite3.connect(uri + "?mode=ro&immutable=1", uri=True)) as db:
            manifest, files = build(db, atlas, sha)
        verify(manifest, atlas, sha, files.__getitem__)
        publish(manifest, files)
    print(f"已校验 {len(CITIES)} 座城市、{sum(v[2] for v in CITIES.values())} 个分区、"
          f"{len(manifest['byId']) - len(CITIES)} 个子地名")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, sqlite3.Error) as error:
        raise SystemExit(str(error)) from error
