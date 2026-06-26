"""Run SpatialLM's inference.py with a longer token-streaming timeout.

Upstream ``inference.py`` hardcodes ``TextIteratorStreamer(timeout=20.0)``. On a
cold start (model warm-up + point-cloud encoding) the *first* token can take
longer than 20s, which makes the streamer raise ``queue.Empty`` and the whole run
fails. Rather than forking/editing the upstream repo (which gets lost on
re-clone and lives in a WSL path we can't always reach), this thin wrapper
monkeypatches the streamer's timeout and then delegates to the real script.

Usage (drop-in, same args as inference.py after the first):
    python run_inference.py /path/to/inference.py --point_cloud ... --output ...

Override the timeout with the SPATIALLM_STREAMER_TIMEOUT env var (seconds).
"""

from __future__ import annotations

import os
import runpy
import sys

STREAMER_TIMEOUT = float(os.environ.get("SPATIALLM_STREAMER_TIMEOUT", "600"))


def _patch_streamer_timeout() -> None:
    """Force every TextIteratorStreamer to use a generous timeout."""
    try:
        from transformers.generation import streamers
    except Exception as exc:  # noqa: BLE001
        print(f"[run_inference] could not patch streamer timeout: {exc}", file=sys.stderr)
        return

    streamer_cls = streamers.TextIteratorStreamer
    original_init = streamer_cls.__init__

    def patched_init(self, *args, **kwargs):  # type: ignore[no-untyped-def]
        kwargs["timeout"] = STREAMER_TIMEOUT
        original_init(self, *args, **kwargs)

    streamer_cls.__init__ = patched_init  # type: ignore[method-assign]
    print(f"[run_inference] streamer timeout set to {STREAMER_TIMEOUT}s", flush=True)


def main() -> None:
    if len(sys.argv) < 2:
        print("usage: run_inference.py <inference.py> [inference args...]", file=sys.stderr)
        raise SystemExit(2)

    target = sys.argv[1]
    # Present the remaining args to inference.py exactly as if it were invoked directly.
    sys.argv = [target, *sys.argv[2:]]
    _patch_streamer_timeout()
    runpy.run_path(target, run_name="__main__")


if __name__ == "__main__":
    main()
