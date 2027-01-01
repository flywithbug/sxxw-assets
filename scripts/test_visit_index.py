"""Exercise visit page replacement and the publication checks with disposable data."""

from contextlib import closing
import gzip
from pathlib import Path
import runpy
import sqlite3
import tempfile
import unittest
import zlib


visit = runpy.run_path(str(Path(__file__).with_name("visit-index.py")))
apply = visit["apply_patch"]
PAGE = visit["PAGE"]
record = visit["RECORD"].pack


class VisitIndexTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name) / "v2.sqlite"
        self.base.write_bytes(b"a" * PAGE + b"b" * PAGE)

    def test_round_trip_reuses_unmodified_middle_pages(self):
        target = self.base.with_name("v3.sqlite")
        data = b"c" * PAGE + b"b" * PAGE + b"d" * PAGE
        target.write_bytes(data)
        patch = visit["make_patch"](self.base, target)
        self.assertEqual(gzip.decompress(patch), record(0, b"c" * PAGE) + record(2, b"d" * PAGE))
        apply(self.base, patch, len(data))
        self.assertEqual(self.base.read_bytes(), data)

    def test_rejects_corrupt_streams(self):
        patch = gzip.compress(record(0, b"c" * PAGE))
        for invalid in [patch[:-1], patch + b"junk", patch + patch, gzip.compress(b""),
                        gzip.compress(record(0, b"a")[:-1])]:
            with self.subTest(length=len(invalid)), self.assertRaises((ValueError, zlib.error)):
                apply(self.base, invalid, PAGE * 2)

    def test_rejects_duplicate_out_of_order_missing_or_excess_pages(self):
        for indexes, pages in [([1, 1], 2), ([1, 0], 2), ([3], 4), ([2], 2), ([0], 3)]:
            with self.subTest(indexes=indexes), self.assertRaises(ValueError):
                apply(self.base, gzip.compress(b"".join(record(i, b"x") for i in indexes)), PAGE * pages)

    def test_rejects_oversized_output(self):
        patch = gzip.compress(bytes(visit["MAX_PATCH"] + 1), compresslevel=1)
        with self.assertRaises(ValueError):
            apply(self.base, patch, PAGE * 2)

    def test_visit_id_overrides_district_and_must_match_paint(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.executescript("""
                CREATE TABLE areas(visitID,atlasID,administrative);
                INSERT INTO areas VALUES('city','district',1),(NULL,'county',1),(NULL,'place',0);
                CREATE TABLE paint(visitID);
                INSERT INTO paint VALUES('city'),('county');
            """)
            self.assertEqual(visit["boundary_ids"](db), {"city", "county"})
            db.execute("INSERT INTO paint VALUES('district')")
            with self.assertRaises(ValueError):
                visit["boundary_ids"](db)

    def test_rejects_unknown_ids_missing_cities_and_wrong_names(self):
        atlas = {"a": dict(cc="CN", name="A", province="P", lat=1, lon=2, tz="Asia/Shanghai")}
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE TABLE visit_cities(visitID PRIMARY KEY, cc,name,province,lat,lon,tz)")
            db.execute("INSERT INTO visit_cities VALUES('a','CN','A','P',1,2,'Asia/Shanghai')")
            visit["check_rows"](db, {"a"}, atlas)
            for ids in ({"b"}, {"a", "b"}):
                with self.assertRaises(ValueError):
                    visit["check_rows"](db, ids, atlas)
            db.execute("UPDATE visit_cities SET name='B'")
            with self.assertRaises(ValueError):
                visit["check_rows"](db, {"a"}, atlas)


if __name__ == "__main__":
    unittest.main()
