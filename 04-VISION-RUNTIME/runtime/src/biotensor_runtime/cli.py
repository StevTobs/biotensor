"""biotensor-runtime command line.

    biotensor-runtime info  model.btpkg                       check a package and show what will run
    biotensor-runtime run   model.btpkg SOURCE [options]      Free: pictures / folder / video / camera → results
    biotensor-runtime serve --models-dir DIR [--load a.btpkg] Pro: REST API (+ streams with automation)
    biotensor-runtime license status | refresh | activate     Runtime Pro licence on this computer

Exit codes: 0 ok, 2 bad input or package, 3 licence does not include the feature, 4 source / device unavailable.
Errors are printed as one JSON line on stderr: {"error": {"code", "message"}}.
"""

from __future__ import annotations

import argparse
import getpass
import ipaddress
import json
import os
import sys
from pathlib import Path
from typing import Any

from biotensor_runtime import __version__
from biotensor_runtime.errors import RuntimeErrorCode, RuntimeFailure
from biotensor_runtime.licensing import Licensing, RuntimeConfig

EXIT = {"BT-RUN-0204": 3, "BT-RUN-0305": 3, "BT-RUN-0303": 4, "BT-RUN-0301": 4}


def default_data_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(base) / "BIOTENSOR" / "VisionRuntime"


def _print(obj: Any) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def cmd_info(args: argparse.Namespace, cfg: RuntimeConfig, lic: Licensing) -> int:
    from biotensor_runtime.loader import load_package

    model = load_package(
        args.package,
        device=args.device,
        prefer=args.prefer,
        trusted_keys=cfg.trusted_package_keys,
        require_trusted=cfg.require_trusted_packages,
    )
    try:
        m = model.manifest
        info = model.info()
        info.update(
            input=m["input"],
            output=m["output"],
            files=[{k: e.get(k) for k in ("path", "format", "precision", "target")} for e in m["models"]],
            evaluation=m.get("evaluation"),
            provenance=m.get("provenance"),
            edition=lic.edition(),
        )
        missing = [f for f in m["runtime"].get("requires", []) if not lic.has(f)]
        info["can_run_here"] = not missing
        info["needs_pro_for"] = missing
        _print(info)
    finally:
        model.close()
    return 0


def cmd_run(args: argparse.Namespace, cfg: RuntimeConfig, lic: Licensing) -> int:
    from biotensor_runtime.service import ModelService
    from biotensor_runtime.sources import ResultWriter, annotate, frames

    svc = ModelService(lic, cfg, args.device)
    model = svc.load(args.package, prefer=args.prefer)
    out_fh = open(args.out, "w", encoding="utf-8", newline="") if args.out else sys.stdout  # noqa: SIM115
    save_dir = Path(args.save_dir) if args.save_dir else None
    if save_dir:
        save_dir.mkdir(parents=True, exist_ok=True)
    colors = {c["id"]: c["color"] for c in model.manifest["classes"] if c.get("color")}
    done = failed = 0
    try:
        writer = ResultWriter(out_fh, args.format)
        for fr in frames(args.source, every=args.every, max_frames=args.max_frames):
            if fr.image is None:
                writer.error(fr.name, RuntimeErrorCode.PICTURE_UNREADABLE.value, "The picture could not be read.")
                failed += 1
                continue
            res = model.infer(fr.image, threshold=args.threshold, masks=args.format == "jsonl" or save_dir is not None)
            writer.write(fr.name, res)
            if save_dir:
                stem = Path(fr.name.replace("#", "_")).stem
                annotate(fr.image, res, colors).save(save_dir / f"{stem}_{fr.index:06d}.jpg", quality=90)
            done += 1
    except KeyboardInterrupt:
        pass
    finally:
        if out_fh is not sys.stdout:
            out_fh.close()
        svc.close()
    sys.stderr.write(json.dumps({"summary": {"pictures": done, "unreadable": failed, "backend": model.runner.name}}) + "\n")
    return 0 if done or not failed else 2


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def cmd_serve(args: argparse.Namespace, cfg: RuntimeConfig, lic: Licensing) -> int:
    from biotensor_runtime.api import create_app
    from biotensor_runtime.service import ModelService

    api_key = os.environ.get(args.api_key_env) or None
    if not _is_loopback(args.host) and not api_key:
        raise RuntimeFailure(
            RuntimeErrorCode.INVALID_REQUEST,
            f"Listening on {args.host} opens the API to the network: set an API key in {args.api_key_env} first.",
        )
    if api_key and len(api_key) < 16:
        raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "The API key must be at least 16 characters.")
    svc = ModelService(lic, cfg, args.device)
    app = create_app(svc, models_dir=Path(args.models_dir), data_dir=Path(args.data_dir), api_key=api_key)
    for p in args.load or []:
        m = svc.load(Path(args.models_dir) / p if not Path(p).is_absolute() else Path(p))
        sys.stderr.write(json.dumps({"loaded": m.info()}, ensure_ascii=False) + "\n")
    import uvicorn

    try:
        uvicorn.run(app, host=args.host, port=args.port, log_level="warning", access_log=False)
    finally:
        app.state.streams.stop_all()
        svc.close()
    return 0


def cmd_license(args: argparse.Namespace, cfg: RuntimeConfig, lic: Licensing) -> int:
    if args.action != "status" and lic.client is None:
        raise RuntimeFailure(
            RuntimeErrorCode.INVALID_REQUEST, "Licensing is not configured (license.base_url and pinned_keys in --config)."
        )
    if args.action == "refresh":
        lic.client.ensure_fresh()
    elif args.action == "activate":
        password = os.environ.get("BIOTENSOR_PASSWORD") or getpass.getpass("Password: ")
        lic.client.sign_in(args.email, password)
        lic.client.activate(args.license_id, args.label)
    _print(lic.summary())
    return 0


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="biotensor-runtime", description="BIOTENSOR Vision Runtime " + __version__)
    ap.add_argument("--version", action="version", version=__version__)
    ap.add_argument("--config", type=Path, help="JSON: license.base_url / pinned_keys, packages.trusted_keys / require_trusted")
    ap.add_argument("--data-dir", type=Path, default=default_data_dir())
    sub = ap.add_subparsers(dest="cmd", required=True)

    def device(p: argparse.ArgumentParser) -> None:
        p.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda", "dml", "gpu", "npu"])
        p.add_argument("--prefer", choices=["onnx", "openvino", "tensorrt", "tflite"], help="use only this model format")

    p = sub.add_parser("info", help="check a package and show what will run")
    p.add_argument("package", type=Path)
    device(p)
    p = sub.add_parser("run", help="run a model on pictures, a folder, a video or a camera (Free)")
    p.add_argument("package", type=Path)
    p.add_argument("source", help="picture, folder, video file, camera index (0) or rtsp:// URL")
    p.add_argument("--out", type=Path, help="results file (default: screen)")
    p.add_argument("--format", default="jsonl", choices=["jsonl", "csv"])
    p.add_argument("--save-dir", type=Path, help="also save pictures with the results drawn")
    p.add_argument("--threshold", type=float)
    p.add_argument("--every", type=int, default=1, help="video / camera: use every Nth frame")
    p.add_argument("--max-frames", type=int)
    device(p)
    p = sub.add_parser("serve", help="REST API (Runtime Pro)")
    p.add_argument("--models-dir", type=Path, required=True)
    p.add_argument("--load", action="append", help="package to load at start (repeat for more; more than one needs Pro)")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8470)
    p.add_argument("--api-key-env", default="BIOTENSOR_API_KEY", help="environment variable holding the API key")
    device(p)
    p = sub.add_parser("license", help="Runtime Pro licence on this computer")
    p.add_argument("action", choices=["status", "refresh", "activate"])
    p.add_argument("--email")
    p.add_argument("--license-id")
    p.add_argument("--label")
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        cfg = RuntimeConfig.load(args.config)
        lic = Licensing(cfg, args.data_dir)
        handler = {"info": cmd_info, "run": cmd_run, "serve": cmd_serve, "license": cmd_license}[args.cmd]
        return handler(args, cfg, lic)
    except RuntimeFailure as e:
        sys.stderr.write(json.dumps({"error": {"code": e.code, "message": e.message}}, ensure_ascii=False) + "\n")
        return EXIT.get(e.code, 2)


if __name__ == "__main__":
    raise SystemExit(main())
