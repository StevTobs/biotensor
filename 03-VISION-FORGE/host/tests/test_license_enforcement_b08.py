"""B-08 / L-1: licensed features are refused at the engine, not only hidden in the UI (sample data only).

Entitlements per edition come from the authoritative catalog (bt_license_server catalog/entitlements.v1.json), so
the test follows the policy instead of restating it. Unusable licence states (expired, not activated, invalid ...)
and a build without licensing are refused too; a licence that includes a feature keeps it.
"""
from __future__ import annotations

import json
from importlib import resources
from pathlib import Path

import pytest
from bt_license_client import State

from bt_forge_host.dataset_tools import QUALITY_FEATURE, VERSIONING_FEATURE, DatasetTools
from bt_forge_host.jobs import Jobs
from bt_forge_host.project_service import LICENSE_READ_ONLY, TASK_NOT_LICENSED
from bt_forge_host.rpc import RpcError
from bt_forge_host.training import ADVANCED_FEATURE, LIVE_CAMERA_FEATURE, TrainingService

from .test_dataset import make_images, run_import, setup
from .test_project_service import err, status
from .test_project_settings import Licence
from .test_training import WEIGHTS

pytest.importorskip("bt_license_server")
CATALOG = json.loads(
    (resources.files("bt_license_server") / "catalog" / "entitlements.v1.json").read_text(encoding="utf-8"))
EDITIONS = ("lite", "professional", "enterprise", "education")


def entitlements(edition: str) -> dict[str, bool | int]:
    return {k: f["values"][edition] for k, f in CATALOG["features"].items() if edition in f["values"]}


def env(tmp_path: Path, ent: dict[str, bool | int], state: State = State.ACTIVE, task: str = "classification"):
    lic = Licence(status(state=state, entitlements=ent))
    ds, projects, jobs, _folder = setup(tmp_path, task, Licence(status(entitlements=entitlements("professional"))))
    assert run_import(ds, jobs, make_images(tmp_path / "src", 4))["status"] == "completed"
    projects._license_status = lic  # the licence changes after the project was set up (e.g. a Lite trial)
    tools = DatasetTools(projects, jobs, ds)
    training = TrainingService(projects, Jobs(), None, None, WEIGHTS)
    return tools, training, lic


# Each engine call that needs a licensed feature: (feature, call)
CALLS = {
    "dataset.quality": (QUALITY_FEATURE, lambda t, _tr: t.quality({})),
    "dataset.qualityReport": (QUALITY_FEATURE, lambda t, _tr: t.quality_report({})),
    "dataset.analysis": (QUALITY_FEATURE, lambda t, _tr: t.analysis({})),
    "dataset.versions": (VERSIONING_FEATURE, lambda t, _tr: t.versions({})),
    "dataset.freeze": (VERSIONING_FEATURE, lambda t, _tr: t.freeze({"name": "v1"})),
    "train.start version_id": (VERSIONING_FEATURE, lambda _t, tr: tr.start({"version_id": 1})),
    "train.start advanced": (ADVANCED_FEATURE, lambda _t, tr: tr.start({"batch_size": 8})),
    "export.predict camera": (LIVE_CAMERA_FEATURE, lambda _t, tr: tr.predict({"name": "m", "image": "x",
                                                                             "camera": True})),
}


def outcome(call, tools, training) -> str | int | None:
    """None when the licence let the call through (it may still fail later for another reason)."""
    try:
        call(tools, training)
    except RpcError as e:
        code = (e.data or {}).get("code", e.code)
        return code if code in (TASK_NOT_LICENSED, LICENSE_READ_ONLY) else None
    return None


@pytest.mark.parametrize("edition", EDITIONS)
def test_permission_matrix_follows_the_catalog(tmp_path: Path, edition: str) -> None:
    ent = entitlements(edition)
    tools, training, _lic = env(tmp_path, ent)
    for name, (feature, call) in CALLS.items():
        got = outcome(call, tools, training)
        if ent.get(feature) is True:
            assert got is None, f"{edition}: {name} must stay allowed"
        else:
            assert got == TASK_NOT_LICENSED, f"{edition}: {name} must be refused ({feature})"


def test_lite_is_refused_every_professional_dataset_and_training_feature(tmp_path: Path) -> None:
    # the catalog's Lite really lacks them (guards against the matrix test passing on an empty catalog)
    lite = entitlements("lite")
    for feature in (QUALITY_FEATURE, VERSIONING_FEATURE, ADVANCED_FEATURE, LIVE_CAMERA_FEATURE):
        assert lite.get(feature) is False
    tools, _tr, _lic = env(tmp_path, lite)
    with pytest.raises(RpcError) as e:
        tools.analysis({})
    assert err(e) == TASK_NOT_LICENSED and e.value.data["feature"] == QUALITY_FEATURE
    # basic training (architecture / epochs, the presets) is not an Advanced Mode setting
    tr = TrainingService(tools.projects, Jobs(), None, None, WEIGHTS)
    assert outcome(lambda _t, t: t.start({"architecture": "x", "epochs": 3}), tools, tr) is None


@pytest.mark.parametrize("state", [State.EXPIRED, State.NOT_ACTIVATED, State.INVALID, State.REVOKED,
                                   State.CLOCK_SUSPECT, State.DEVICE_CHANGED])
def test_an_unusable_licence_is_refused_even_with_the_features(tmp_path: Path, state: State) -> None:
    tools, training, _lic = env(tmp_path, entitlements("enterprise"), state=state)
    for name, (_feature, call) in CALLS.items():
        assert outcome(call, tools, training) in (TASK_NOT_LICENSED, LICENSE_READ_ONLY), name


def test_no_licensing_in_the_build_is_refused(tmp_path: Path) -> None:
    tools, training, _lic = env(tmp_path, entitlements("enterprise"))
    tools.projects._license_status = lambda: None
    for name, (_feature, call) in CALLS.items():
        assert outcome(call, tools, training) in (TASK_NOT_LICENSED, LICENSE_READ_ONLY), name


def test_a_licence_change_while_open_takes_effect_at_once(tmp_path: Path) -> None:
    tools, _tr, lic = env(tmp_path, entitlements("professional"))
    assert tools.analysis({})["task"] == "classification"
    lic.st = status(entitlements=entitlements("lite"))  # e.g. the lease was refreshed as a Lite trial
    with pytest.raises(RpcError) as e:
        tools.analysis({})
    assert err(e) == TASK_NOT_LICENSED


def test_reading_a_licensed_report_works_on_a_read_only_project(tmp_path: Path) -> None:
    tools, _tr, _lic = env(tmp_path, entitlements("professional"))
    tools.projects.require_open().summary["read_only"] = True  # e.g. open in another window
    assert tools.analysis({})["task"] == "classification"
    assert tools.versions({})["versions"] == []
    with pytest.raises(RpcError) as e:  # changing it is still refused
        tools.freeze({"name": "v1"})
    assert err(e) != TASK_NOT_LICENSED


def test_camera_flag_must_be_a_boolean(tmp_path: Path) -> None:
    _tools, training, _lic = env(tmp_path, entitlements("professional"))
    with pytest.raises(RpcError) as e:
        training.predict({"name": "m", "image": "x", "camera": "yes"})
    assert e.value.code == -32602
