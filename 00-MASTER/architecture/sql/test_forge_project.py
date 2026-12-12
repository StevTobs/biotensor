"""Constraint tests for forge_project.sqlite.sql (BT-01.03.05). Used by CI.

Run from the workspace root: python 00-MASTER/architecture/sql/test_forge_project.py
"""
import sqlite3
import sys
from pathlib import Path

SCHEMA = Path(__file__).with_name("forge_project.sqlite.sql").read_text(encoding="utf-8")
failures = []


def expect_error(db, label, sql, params=()):
    try:
        db.execute(sql, params)
    except sqlite3.IntegrityError:
        print(f"PASS {label}")
        return
    failures.append(label)
    print(f"FAIL {label}: accepted")


db = sqlite3.connect(":memory:")
db.executescript(SCHEMA)
now = "2026-12-13T08:00:00Z"
db.execute("INSERT INTO project VALUES ('p1', 'Example', 'detection', ?, ?)", (now, now))
db.execute("INSERT INTO class (id, name, color) VALUES (1, 'normal', '#39E6B0')")
db.execute("INSERT INTO source (id, kind, origin, session, imported_at) VALUES (1, 'video', 'C:/clip.mp4', 'clip-1', ?)", (now,))
db.execute("INSERT INTO image (id, source_id, path, sha256, width, height, created_at) VALUES (1, 1, 'images/a.jpg', 'aa', 640, 480, ?)", (now,))
db.execute("INSERT INTO annotation (image_id, class_id, kind, geometry, updated_at) VALUES (1, 1, 'box', '[1,2,3,4]', ?)", (now,))
db.execute("INSERT INTO dataset_version VALUES (1, 'v1', 42, 'session', '{}', ?, 'hash')", (now,))
db.execute("INSERT INTO dataset_item VALUES (1, 1, 'train')")
print("PASS schema loads and accepts valid rows")

expect_error(db, "unknown task rejected", "INSERT INTO project VALUES ('p2', 'x', 'pose', ?, ?)", (now, now))
expect_error(db, "bad class colour rejected", "INSERT INTO class (name, color) VALUES ('x', 'red')")
expect_error(db, "duplicate image path rejected",
             "INSERT INTO image (source_id, path, sha256, width, height, created_at) VALUES (1, 'images/a.jpg', 'bb', 1, 1, ?)", (now,))
expect_error(db, "zero-size image rejected",
             "INSERT INTO image (source_id, path, sha256, width, height, created_at) VALUES (1, 'images/b.jpg', 'bb', 0, 1, ?)", (now,))
expect_error(db, "box without geometry rejected",
             "INSERT INTO annotation (image_id, class_id, kind, updated_at) VALUES (1, 1, 'box', ?)", (now,))
expect_error(db, "annotation for missing image rejected (foreign key)",
             "INSERT INTO annotation (image_id, class_id, kind, updated_at) VALUES (99, 1, 'label', ?)", (now,))
expect_error(db, "confidence above 1 rejected",
             "INSERT INTO annotation (image_id, class_id, kind, geometry, confidence, updated_at) VALUES (1, 1, 'box', '[]', 1.5, ?)", (now,))
expect_error(db, "unknown split rejected",
             "UPDATE dataset_item SET split = 'holdout'")
expect_error(db, "job progress above 1 rejected",
             "INSERT INTO job VALUES ('j1', 'train', 'running', 1.2, '{}', NULL, ?, ?)", (now, now))

db.execute("DELETE FROM dataset_item")
db.execute("DELETE FROM image WHERE id = 1")
left = db.execute("SELECT count(*) FROM annotation").fetchone()[0]
print(("PASS" if left == 0 else "FAIL") + " deleting an image removes its annotations")
if left:
    failures.append("cascade")

print(f"\n{'FAILED' if failures else 'OK'}: {len(failures)} problem(s)")
sys.exit(1 if failures else 0)
