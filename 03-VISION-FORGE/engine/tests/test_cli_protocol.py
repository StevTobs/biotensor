"""The engine's event stream reaches the host as each event is written (training progress bar, BT-04.05).

With a buffered pipe, ~200-byte progress events stayed in an 8 KB buffer until the process ended, so the
progress bar jumped from 0 to 100 %."""
from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
CHILD = """
import sys, time
sys.path.insert(0, sys.argv[1])
from biotensor_engine.cli import _emitter, _protocol_stream
emit = _emitter(_protocol_stream())
print("native noise on fd 1 goes to stderr")
emit({"event": "progress", "progress": 0.5})
time.sleep(5)
emit({"event": "done"})
"""


def test_each_event_arrives_while_the_engine_is_still_running():
    start = time.monotonic()
    proc = subprocess.Popen([sys.executable, "-c", CHILD, str(ENGINE)], stdout=subprocess.PIPE,  # noqa: S603
                            stderr=subprocess.DEVNULL, text=True)
    try:
        assert proc.stdout
        first = proc.stdout.readline()
        took = time.monotonic() - start
        assert first.strip() == '{"event":"progress","progress":0.5}'
        assert proc.poll() is None, "the first event only arrived when the engine exited"
        assert took < 4.5
        assert proc.stdout.readline().strip() == '{"event":"done"}'
    finally:
        proc.kill()
        proc.wait()
