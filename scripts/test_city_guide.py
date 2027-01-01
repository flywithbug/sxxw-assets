"""Exercise city-guide grouping with small in-memory boundary databases."""

from collections import defaultdict
import json
from pathlib import Path
import runpy
import sqlite3
import unittest


guide = runpy.run_path(str(Path(__file__).with_name("city-guide.py")))


def rectangle(x, y, size):
    # Four vertices in E6 units. All ZigZag deltas here fit in one byte.
    step = 2 * size
    return bytes([4, 2 * x, 2 * y, step, 0, 0, step, step - 1, 0])


def place(x, y, state="California"):
    return dict(cc="US", areaEN=state, lon=x / 1_000_000, lat=y / 1_000_000)


class CityGuideTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)

    def create_areas(self):
        self.db.executescript("""
            CREATE TABLE bounds(id, minX, maxX, minY, maxY);
            CREATE TABLE areas(id, atlasID, administrative, layer, rings, visitID, priority, countyCode);
        """)

    def test_us_requires_one_unambiguous_same_state_county(self):
        self.create_areas()
        self.db.execute("INSERT INTO bounds VALUES (1, 0, 50, 0, 50), (2, 40, 90, 30, 80)")
        west, east = "us-county-06001", "us-county-06003"
        self.db.executemany("INSERT INTO areas VALUES (?, ?, 1, 'US-county', ?, NULL, 0, NULL)", [
            (1, west, bytes([2]) + rectangle(0, 0, 50) + rectangle(10, 10, 10)),
            (2, east, bytes([1]) + rectangle(40, 30, 50)),
        ])
        atlas = {
            west: place(5, 5),
            east: place(80, 70),
            "inside": place(5, 5),
            "other": place(80, 70),
            "mapped": dict(place(80, 70), mapLon=0.000005, mapLat=0.000005),
            "edge": place(0, 25),
            "vertex": place(50, 0),
            "hole": place(15, 15),
            "hole-edge": place(20, 15),
            "overlap": place(45, 40),
            "inside-and-edge": place(40, 40),
            "cross-state": place(5, 5, "Nevada"),
        }
        places = set(atlas) - {west, east}
        counties = guide["append_hits"](self.db, atlas, {"inside"}, defaultdict(list), places)
        self.assertEqual(guide["us_counties"](counties, atlas),
                         {"inside": west, "other": east, "mapped": west})

    def test_representative_points_respect_masks_edges_and_visit_ids(self):
        self.create_areas()
        self.db.executescript("""
            INSERT INTO bounds VALUES (1, 0, 50, 0, 50), (2, 10, 30, 10, 30), (3, 0, 50, 0, 50);
        """)
        outer = bytes([1]) + rectangle(0, 0, 50)
        mask = bytes([1]) + rectangle(10, 10, 20)
        self.db.executemany("INSERT INTO areas VALUES (?, ?, ?, 'test', ?, ?, ?, NULL)", [
            (1, "district", 1, outer, "city", -1),
            (2, "", 1, mask, None, 95),
            (3, "ignored", 0, outer, None, 100),
        ])
        atlas = {"city": place(1, 1), "covered": place(5, 5), "mask": place(20, 20),
                 "edge": place(10, 15), "outside": place(90, 90)}
        unmatched = set(atlas) - {"city"}
        hits = defaultdict(list)
        guide["append_hits"](self.db, atlas, unmatched, hits)
        result = guide["map_coverage"](atlas, unmatched, set(), hits)
        self.assertEqual(result["targets"], {"covered": "city"})
        self.assertEqual(result["problems"], {"mask": "ambiguous", "edge": "ambiguous", "outside": "uncovered"})

    def test_highest_priority_wins_across_databases_except_on_conflict(self):
        hits = {
            "winner": [(-1, None), (50, ("city", None)), (0, ("county", None))],
            "duplicates": [(1, ("city", None)), (1, ("city", None))],
            "conflict": [(1, ("city", None)), (1, ("county", None))],
            "districts": [(1, ("city", "a")), (1, ("city", "b"))],
            "cross": [(1, ("foreign", None)), (0, ("city", None))],
            "parent": [(1, ("county", None))],
        }
        atlas = {key: {"cc": "US"} for key in hits}
        atlas.update(city={"cc": "US"}, foreign={"cc": "CA"})
        result = guide["map_coverage"](atlas, set(hits), {"parent"}, hits)
        self.assertEqual(result, {
            "targets": {"winner": "city", "duplicates": "city"},
            "problems": {"conflict": "ambiguous", "districts": "ambiguous", "cross": "region"},
            "parents": ["parent"],
        })

    def test_prefecture_requires_all_registered_administrative_children(self):
        self.create_areas()
        self.db.executescript("""
            CREATE TABLE counties(parentAtlasID, code, atlasID);
            CREATE TABLE atlas_areas(atlasID, areaID);
            INSERT INTO counties VALUES ('P', '01', 'a'), ('P', '02', 'b');
            INSERT INTO atlas_areas VALUES ('P', 1), ('P', 2);
            INSERT INTO areas(id, atlasID, administrative, countyCode) VALUES (1, 'a', 1, '01'), (2, 'b', 0, '02');
        """)
        atlas = {"P": {"cc": "CN"}}
        self.assertEqual(guide["prefecture_boundaries"](self.db, atlas, {"P"}), set())
        self.db.execute("UPDATE areas SET administrative=1 WHERE id=2")
        self.assertEqual(guide["prefecture_boundaries"](self.db, atlas, {"P"}), {"P"})

    def test_different_regions_can_overlap_but_cannot_reuse_the_entire_face_set(self):
        self.create_areas()
        self.db.executescript("""
            CREATE TABLE atlas_areas(atlasID, areaID);
            INSERT INTO atlas_areas VALUES ('city', 1), ('city', 2), ('district', 1);
            INSERT INTO bounds(id) VALUES (1), (2);
            INSERT INTO areas(id, atlasID, administrative, rings)
                VALUES (1, 'district', 1, X'0102'), (2, 'city', 1, X'0102');
        """)
        expected = {"city", "district"}
        guide["verify_directory_shapes"](self.db, expected)
        with self.assertRaises(ValueError):
            guide["verify_directory_shapes"](self.db, expected | {"missing"})
        self.db.execute("INSERT INTO atlas_areas VALUES ('district', 2)")
        with self.assertRaises(ValueError):
            guide["verify_directory_shapes"](self.db, expected)

    def test_each_visit_owns_a_drawable_face_in_the_same_database(self):
        self.db.execute("CREATE TABLE paint(visitID, rings)")
        self.db.execute("INSERT INTO paint VALUES ('city', X'0102')")
        links = {"city": {(0, "city")}, "district": {(0, "city")}}
        guide["verify_paint"](self.db, links, 0)
        with self.assertRaises(ValueError):
            guide["verify_paint"](self.db, links, 1)
        self.db.execute("DELETE FROM paint")
        with self.assertRaises(ValueError):
            guide["verify_paint"](self.db, links, 0)

    def test_outline_packs_keep_parent_and_siblings_with_original_ring_bytes(self):
        self.create_areas()
        self.db.executescript("""
            CREATE TABLE counties(code, name, parentAtlasID);
            INSERT INTO counties VALUES ('01', '甲县', 'P'), ('02', '乙县', 'P');
        """)
        rings = [bytes([1]) + rectangle(x, 0, 20) for x in (1, 2, 3)]
        self.db.executemany("INSERT INTO areas VALUES (?, ?, ?, 'test', ?, ?, 1, ?)", [
            (1, "b", 1, rings[2], None, "02"),
            (2, "a", 1, rings[0], None, "01"),
            (3, "a", 1, rings[1], None, "01"),
            (4, "other", 1, rings[0], None, None),
            (5, "address", 0, rings[0], None, None),
            (6, "masked", 1, rings[0], "", None),
            (7, "", 1, rings[0], None, None),
        ])
        atlas = {key: {"cc": "CN"} for key in ("P", "a", "b")}
        atlas["other"] = {"cc": "AU"}
        files = {}
        index = guide["preview_index"]([self.db], atlas, set(atlas), files, target=60)
        self.assertEqual(index["byId"], {"other": 0, "P": 1, "a": 1, "b": 1})
        self.assertEqual(len(index["packs"]), 2)
        entry = index["packs"][1]
        data = files[guide["GUIDE"] / entry["path"]]
        self.assertEqual(entry["bytes"], len(data))
        self.assertEqual(entry["sha256"], guide["digest"](data))
        start = 4 + int.from_bytes(data[:4], "little")
        self.assertEqual(json.loads(data[4:start]), [
            ["a", "01", "甲县", "P", len(rings[0])],
            ["a", "01", "甲县", "P", len(rings[1])],
            ["b", "02", "乙县", "P", len(rings[2])],
        ])
        self.assertEqual(data[start:], b"".join(rings))
        with self.assertRaises(ValueError):
            guide["preview_index"]([self.db], atlas, set(atlas) | {"missing"}, {})

    def test_cn_prefers_exact_codes_and_requires_unique_administrative_parent(self):
        self.db.executescript("""
            CREATE TABLE counties(code, parentAtlasID);
            CREATE TABLE areas(atlasID, countyCode, administrative);
            INSERT INTO counties VALUES ('440222', 'A'), ('440306', 'B'), ('440399', 'self');
            INSERT INTO areas VALUES ('coded', '440306', 1),
                ('uncoded', '440306', 1), ('uncoded', '440222', 0),
                ('conflict', '440222', 1), ('conflict', '440306', 1);
        """)
        atlas = {key: dict(cc="CN", province="广东省")
                 for key in ("A", "B", "coded", "city", "uncoded", "conflict", "self")}
        atlas["coded"]["countyCode"] = "440222"
        atlas["city"]["adminCode"] = "440306"
        atlas["self"]["adminCode"] = "440399"
        atlas["other-province"] = dict(cc="CN", province="江苏省", countyCode="440222")
        self.assertEqual(guide["chinese_parents"](self.db, atlas),
                         {"coded": "A", "city": "B", "uncoded": "B"})


if __name__ == "__main__":
    unittest.main()
