"""Isolated subprocess worker for loading local Windows VST3 plugins and opening native plugin GUIs.

Runs in a dedicated Python child process so unstable third-party .vst3 binaries
never crash the main SongwriterAI server process.
"""

from __future__ import annotations

import argparse
import base64
import json
from pathlib import Path
import sys
from typing import Any


def run_worker(
    plugin_path: str,
    *,
    state_b64: str | None = None,
    headless_test: bool = False,
) -> dict[str, Any]:
    path = Path(plugin_path)
    if not path.exists():
        return {"ok": False, "error": f"VST3 plugin not found at {path}"}

    try:
        import pedalboard  # type: ignore
    except Exception as exc:
        return {"ok": False, "error": f"pedalboard package is not installed: {exc}"}

    try:
        plugin = pedalboard.load_plugin(str(path))
        if state_b64:
            try:
                raw_bytes = base64.b64decode(state_b64.encode("ascii"))
                plugin.raw_state = raw_bytes
            except Exception as state_exc:
                return {"ok": False, "error": f"Failed to restore saved VST3 raw_state: {state_exc}"}

        if not headless_test:
            plugin.show_editor()

        new_state = getattr(plugin, "raw_state", b"")
        encoded_state = base64.b64encode(bytes(new_state)).decode("ascii") if new_state else ""
        plugin_name = str(getattr(plugin, "name", None) or path.stem)
        return {
            "ok": True,
            "pluginName": plugin_name,
            "rawStateB64": encoded_state,
        }
    except Exception as exc:
        return {"ok": False, "error": f"VST3 plugin error ({path.name}): {exc}"}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="SongwriterAI isolated VST3 native editor worker")
    parser.add_argument("--plugin", required=True, help="Full path to .vst3 bundle")
    parser.add_argument("--state-b64", default=None, help="Optional base64 raw_state to restore")
    parser.add_argument("--headless-test", action="store_true", help="Skip show_editor() for automated validation")
    args = parser.parse_args(argv)

    result = run_worker(args.plugin, state_b64=args.state_b64, headless_test=bool(args.headless_test))
    print(json.dumps(result))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
