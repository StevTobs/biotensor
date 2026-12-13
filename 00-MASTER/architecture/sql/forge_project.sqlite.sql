-- Vision Forge Project database — reference schema (BT-01.03.05). SQLite 3.35+.
-- One database per Project: <project>/project.db, with images and models as files beside it.
-- Draft for approval; implemented with migrations in BT-04. Paths are relative to the Project folder.

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;              -- crash-safe writes, readers do not block the writer

CREATE TABLE meta (                     -- schema_version, project_id, created_with_app_version
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE project (
    id          TEXT PRIMARY KEY,       -- UUID
    name        TEXT NOT NULL,
    task        TEXT NOT NULL CHECK (task IN ('classification', 'detection', 'instance-segmentation')),
    created_at  TEXT NOT NULL,          -- ISO 8601 UTC
    updated_at  TEXT NOT NULL
);

CREATE TABLE class (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    color       TEXT NOT NULL CHECK (color GLOB '#[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]'),
    sort_order  INTEGER NOT NULL DEFAULT 0,
    deleted     INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
);

CREATE TABLE source (                   -- an import: folder, video, or existing annotation set
    id          INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('images', 'folder', 'video', 'annotation')),
    origin      TEXT NOT NULL,          -- original path as given by the user (display only)
    session     TEXT,                   -- capture session / video id, used to split without leakage
    imported_at TEXT NOT NULL
);

CREATE TABLE image (
    id          INTEGER PRIMARY KEY,
    source_id   INTEGER NOT NULL REFERENCES source(id),
    path        TEXT NOT NULL UNIQUE,   -- relative, e.g. images/ab/abcd....jpg
    sha256      TEXT NOT NULL,
    width       INTEGER NOT NULL CHECK (width > 0),
    height      INTEGER NOT NULL CHECK (height > 0),
    frame_index INTEGER,                -- for frames extracted from video
    status      TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'corrupted', 'duplicate', 'excluded')),
    quality     REAL,                   -- image quality score, NULL until assessed
    created_at  TEXT NOT NULL
);
CREATE INDEX image_sha_idx ON image (sha256);
CREATE INDEX image_source_idx ON image (source_id);

CREATE TABLE annotation (
    id          INTEGER PRIMARY KEY,
    image_id    INTEGER NOT NULL REFERENCES image(id) ON DELETE CASCADE,
    class_id    INTEGER NOT NULL REFERENCES class(id),
    kind        TEXT NOT NULL CHECK (kind IN ('label', 'box', 'polygon', 'mask')),
    geometry    TEXT,                   -- JSON: box [x,y,w,h] px, polygon [[x,y],...]; NULL for label
    mask_path   TEXT,                   -- RLE / PNG file for masks
    origin      TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'model', 'imported')),
    confidence  REAL CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
    review      TEXT NOT NULL DEFAULT 'none' CHECK (review IN ('none', 'accepted', 'rejected')),
    updated_at  TEXT NOT NULL,
    CHECK ((kind = 'label') = (geometry IS NULL AND mask_path IS NULL) OR kind = 'mask')
);
CREATE INDEX annotation_image_idx ON annotation (image_id);

CREATE TABLE dataset_version (          -- frozen snapshot used for training (Dataset Versioning)
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    split_seed  INTEGER NOT NULL,
    split_by    TEXT NOT NULL CHECK (split_by IN ('image', 'session')),  -- 'session' prevents leakage between near-identical frames
    ratios      TEXT NOT NULL,          -- JSON {"train":0.7,"val":0.15,"test":0.15}
    created_at  TEXT NOT NULL,
    manifest_sha256 TEXT NOT NULL       -- hash of (image sha, annotations, split) to prove reproducibility
);

CREATE TABLE dataset_item (
    version_id  INTEGER NOT NULL REFERENCES dataset_version(id) ON DELETE CASCADE,
    image_id    INTEGER NOT NULL REFERENCES image(id),
    split       TEXT NOT NULL CHECK (split IN ('train', 'val', 'test')),
    PRIMARY KEY (version_id, image_id)
);

CREATE TABLE training_run (
    id          INTEGER PRIMARY KEY,
    version_id  INTEGER NOT NULL REFERENCES dataset_version(id),
    base_model  TEXT NOT NULL,          -- must be listed in the model registry with its licence
    config      TEXT NOT NULL,          -- JSON of all hyperparameters, seed included
    status      TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'completed', 'failed', 'cancelled')),
    error_code  TEXT,                   -- BT-ENG-xxxx when failed
    started_at  TEXT,
    ended_at    TEXT,
    checkpoint_path TEXT,
    hardware    TEXT                    -- JSON snapshot: GPU, VRAM, driver, CUDA
);

CREATE TABLE metric (
    run_id      INTEGER NOT NULL REFERENCES training_run(id) ON DELETE CASCADE,
    epoch       INTEGER NOT NULL,
    split       TEXT NOT NULL CHECK (split IN ('train', 'val', 'test')),
    name        TEXT NOT NULL,          -- loss, map50, precision, recall, f1 ...
    value       REAL NOT NULL,
    PRIMARY KEY (run_id, epoch, split, name)
);

CREATE TABLE model_version (
    id          INTEGER PRIMARY KEY,
    run_id      INTEGER NOT NULL REFERENCES training_run(id),
    name        TEXT NOT NULL,
    weights_path TEXT NOT NULL,
    sha256      TEXT NOT NULL,
    is_best     INTEGER NOT NULL DEFAULT 0 CHECK (is_best IN (0, 1)),
    created_at  TEXT NOT NULL
);

CREATE TABLE export (
    id          INTEGER PRIMARY KEY,
    model_id    INTEGER NOT NULL REFERENCES model_version(id),
    format      TEXT NOT NULL CHECK (format IN ('onnx', 'openvino', 'tensorrt', 'tflite', 'hailo-hef')),
    precision   TEXT NOT NULL CHECK (precision IN ('fp32', 'fp16', 'int8')),
    package_path TEXT NOT NULL,         -- the .btpkg produced
    accuracy_delta REAL,                -- metric change vs. fp32 after conversion
    created_at  TEXT NOT NULL
);

CREATE TABLE workflow (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1,
    graph       TEXT NOT NULL,          -- JSON nodes + edges; AI node count is validated against the licence
    updated_at  TEXT NOT NULL,
    UNIQUE (name, version)
);

CREATE TABLE job (                      -- Background Job Manager; survives restarts for Crash Recovery
    id          TEXT PRIMARY KEY,       -- UUID
    kind        TEXT NOT NULL,          -- import, train, evaluate, export ...
    status      TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'completed', 'failed', 'cancelled')),
    progress    REAL NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 1),
    payload     TEXT NOT NULL,          -- JSON parameters
    error_code  TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
