"""Regression tests for the published overseas district previews, without the App checkout."""

import copy
import json
from pathlib import Path
import runpy
import sqlite3
import unittest


districts = runpy.run_path(str(Path(__file__).with_name("city-districts.py")))
guide = districts["guide"]
root = districts["GUIDE"]


class DistrictTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        entry = guide["resource_entry"]()
        cls.sha = entry["originalSha256"]
        keys = {key for parent, (_, _, _, children) in districts["CITIES"].items()
                for key in (parent, *children.values())}
        cls.atlas = {k: v for k, v in guide["read_atlas"](entry, None).items() if k in keys}
        cls.manifest = guide["read_manifest"](root / "districts.json")
        cls.nyc = (root / cls.manifest["packs"][0]["path"]).read_bytes()

    def test_published_packs_and_reviewed_ids(self):
        districts["verify"](self.manifest, self.atlas, self.sha, Path.read_bytes)
        mapping = self.manifest["byId"]
        self.assertEqual(len(mapping), 32)
        self.assertEqual(len(self.manifest["packs"]), 9)
        self.assertEqual(mapping["5128581"], [0, "", "纽约"])
        self.assertEqual(mapping["5125771"], [0, "US-NYC-1", "纽约"])
        self.assertEqual(mapping["2643741"], [1, "GB-E09000001", "伦敦"])
        self.assertEqual(mapping["8469284"], [2, "JP-13122", "东京"])
        for key in ("4274994", "4900961", "2647421", "2647425", "1816670", "360630", "1138958"):
            self.assertNotIn(key, mapping)

    def test_mismatched_coordinates_and_corrupt_records(self):
        atlas = copy.deepcopy(self.atlas)
        atlas["5125771"].update(mapLat=40.68149, mapLon=-73.83652)  # Queens, not Manhattan
        with self.assertRaisesRegex(ValueError, "代表点"):
            districts["verify_pack"](self.nyc, "5128581", atlas)
        for damaged in [self.nyc[:-1], self.nyc + b"x", self.nyc.replace(b"US-NYC-1", b"US-NYC-2")]:
            with self.assertRaises(ValueError):
                districts["verify_pack"](damaged, "5128581", self.atlas)

    def test_changed_manifest_wrong_attribution_and_bad_hash(self):
        for field in ("identity", "atlas", "credits", "path", "bytes"):
            manifest = copy.deepcopy(self.manifest)
            if field == "identity":
                manifest["byId"]["5125771"][1] = "US-NYC-4"
            elif field == "atlas":
                manifest["atlasSha256"] = "0" * 64
            elif field == "credits":
                manifest["credits"].reverse()
            elif field == "path":
                manifest["packs"][0]["path"] = "../districts.bin"
            else:
                manifest["packs"][0]["bytes"] += 1
            with self.subTest(field=field), self.assertRaises(ValueError):
                districts["verify"](manifest, self.atlas, self.sha, Path.read_bytes)
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            districts["verify"](self.manifest, self.atlas, self.sha, lambda _: bytes(len(self.nyc)))

    def test_generation_preserves_code_labels_and_original_rings(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript("""
            CREATE TABLE cities(cityID, expected);
            CREATE TABLE owners(visitID, cityID);
            CREATE TABLE counties(cityID, code, name, en, zh);
            CREATE TABLE areas(id, cityID, countyCode, rings);
            INSERT INTO cities VALUES ('1850147', 23);
            INSERT INTO owners VALUES ('1850147', '1850147'), ('8469284', '1850147');
            INSERT INTO counties VALUES ('1850147', 'JP-13122', '葛飾区', 'Katsushika Ward', '葛饰区');
            INSERT INTO areas VALUES (2, '1850147', 'JP-13122', X'0102'), (1, '1850147', 'JP-13122', X'03');
        """)
        data = districts["pack_city"](db, "1850147", self.atlas)
        stop = 4 + int.from_bytes(data[:4], "little")
        self.assertEqual(json.loads(data[4:stop]), [
            ["1850147", "JP-13122", "葛饰区", "", 1],
            ["1850147", "JP-13122", "葛饰区", "", 2],
        ])
        self.assertEqual(data[stop:], bytes([3, 1, 2]))
        db.execute("DELETE FROM owners WHERE visitID='8469284'")
        with self.assertRaisesRegex(ValueError, "父城记录"):
            districts["pack_city"](db, "1850147", self.atlas)


if __name__ == "__main__":
    unittest.main()
