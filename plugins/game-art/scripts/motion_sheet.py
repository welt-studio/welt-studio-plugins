# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=12"]
# ///
"""Lays the frames of a GIF out as one grid, the reference from which Codex redraws them in full quality.

Prints {"frames": N, "columns": C, "rows": R, "width": W, "height": H} on the last line; process_animation.py cuts the redrawn sheet with the same grid.
Run with `uv run scripts/motion_sheet.py raw.gif motion.png`.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from process_animation import grid, read_frames, redraw_columns


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Lays the frames of a GIF out as one grid.")
    parser.add_argument("input", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args(argv)
    frames, _ = read_frames(args.input)
    columns = redraw_columns(len(frames))
    sheet = grid(frames, columns)
    sheet.save(args.out, format="PNG")
    print(json.dumps({"frames": len(frames), "columns": columns, "rows": sheet.height // frames[0].height, "width": sheet.width, "height": sheet.height}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
