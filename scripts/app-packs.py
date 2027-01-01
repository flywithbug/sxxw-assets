"""Build or independently verify the compact iOS catalog and annual artwork."""
import argparse
import hashlib
import json
import plistlib
import re
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "public/timetrails"
V2 = ROOT / "map-data/manifest-v2.json"
ART = ROOT / "yearbook/art"
NAMES = {"Annual" + suffix for suffix in ("Aurora", "Balloon", "SummitLock", "CoastLock",
                                         "OrbitLock", "Coast", "Orbit")}


def require(value, reason):
    if not value:
        raise ValueError(reason)


def verify_drawings(packed, original):
    # Compare decompressed bytes, not the output of a particular zlib version.
    drawings = sorted(plistlib.loads(original).items())
    index = bytearray()
    blocks = []
    for i, (key, value) in enumerate(drawings):
        if i % 64 == 0:
            blocks.append(bytearray())
        index.extend(struct.pack("<B", len(key)) + key.encode("ascii") + struct.pack("<H", len(value)))
        blocks[-1].extend(value)
    sizes = 12 + len(index)
    offset = sizes + 4 * len(blocks)
    require(0 < len(drawings) <= 100000 and packed[12:sizes] == index and
            packed[:12] == struct.pack("<4sII", b"LB02", len(drawings), zlib.crc32(packed[12:offset])),
            "地标目录与源图不一致")
    for i, block in enumerate(blocks):
        length, = struct.unpack_from("<I", packed, sizes + i * 4)
        stream = zlib.decompressobj()
        output = stream.decompress(packed[offset:offset + length], len(block) + 1)
        require(len(block) <= 256 * 1024 and output == block and stream.eof and
                not stream.unused_data and not stream.unconsumed_tail, f"地标块 {i} 不一致")
        offset += length
    require(offset == len(packed), "地标包长度不符")
    print(f"已核对 {len(drawings)} 幅地标，{len(packed)} 字节")


def landmark(manifest):
    entry, = (item for item in manifest["files"] if item["name"] == "GlobeLandmarks.plist")
    return entry


def prepare(args):
    catalog = json.loads(V2.with_name("manifest.json").read_bytes())
    previous = json.loads(V2.read_bytes()) if V2.exists() else None
    if args.check:
        require(previous, "缺少新版地图清单")
        args.revision = previous["revision"]
        part = landmark(previous)["packed"]
        require(re.fullmatch(r"resources/data/GlobeLandmarks-[0-9a-f]{24}\.bin", part["path"]), "地标路径无效")
        packed = (ROOT / part["path"]).read_bytes()
        artwork = (V2.with_name("annual-art.json")).read_bytes()
    else:
        packed = (args.app / "GlobeLandmarks.bin").read_bytes()
        artwork = (args.art / "AnnualArt.json").read_bytes()
        require(artwork == (args.app / "AnnualCovers/AnnualArt.json").read_bytes(), "App 年鉴索引不同步")
        for image in (args.app / "AnnualCovers").glob("TT-CN-*.jpg"):
            require(image.read_bytes() == (ROOT / "yearbook" / image.name).read_bytes(), image.name)
    require(args.revision > catalog["revision"], "新清单版本必须高于旧版")
    catalog["revision"] = args.revision
    entry = landmark(catalog)
    original = (ROOT / entry["parts"][0]["path"]).read_bytes()
    require(hashlib.sha256(original).hexdigest() == entry["sha256"], "旧版地标摘要错误")
    require(0 < len(packed) <= min(len(original), 24 * 1024**2), "地标包大小无效")
    verify_drawings(packed, original)
    digest = hashlib.sha256(packed).hexdigest()
    path = f"resources/data/GlobeLandmarks-{digest[:24]}.bin"
    entry["packed"] = dict(path=path, bytes=len(packed), sha256=digest)
    if previous != catalog:
        require(not args.check and (not previous or args.revision > previous["revision"]), "清单发生变化，须递增版本")
    files = {ROOT / path: packed}
    art = json.loads(artwork)
    require(art["schemaVersion"] == 1 and len(art["items"]) == len(NAMES) and
            {item["name"] for item in art["items"]} == NAMES, "年鉴主题配置错误")
    for item in art["items"]:
        name = item["image"]
        sha = item["sha256"]
        require(re.fullmatch("[a-f0-9]{64}", sha) and name == f'{item["name"]}-{sha[:24]}.car', name)
        data = ((ART if args.check else args.art) / name).read_bytes()
        require(data.startswith(b"BOMStore") and len(data) == item["bytes"] <= 8_000_000 and
                hashlib.sha256(data).hexdigest() == sha, name)
        files[ART / name] = data
    if ART.exists():
        for old in ART.iterdir():
            if old.name == ".DS_Store":
                continue
            match = re.fullmatch(r"Annual[A-Za-z]+-([0-9a-f]{24})\.car", old.name)
            require(match and old.is_file() and hashlib.sha256(old.read_bytes()).hexdigest()[:24] == match[1],
                    f"年鉴图案散列名不符 {old}")
    for dest, data in files.items():
        if dest.exists():
            require(dest.read_bytes() == data, f"禁止覆盖已发布文件 {dest}")
        elif not args.check:
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
        else:
            raise FileNotFoundError(dest)
    if not args.check:
        V2.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        (V2.with_name("annual-art.json")).write_bytes(artwork)
    print(f'地图清单第 {args.revision} 版，已核对 {len(NAMES)} 份年鉴图案')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--app", type=Path, help="TimeTrails SupportFiles directory")
    parser.add_argument("--art", type=Path, help="Output from comm/annual_art/package.py")
    parser.add_argument("--revision", type=int)
    options = parser.parse_args()
    if not options.check and not (options.app and options.art and options.revision):
        parser.error("use --check or supply --app, --art and --revision")
    prepare(options)
