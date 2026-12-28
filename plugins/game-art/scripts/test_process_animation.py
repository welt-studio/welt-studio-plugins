# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=12"]
# ///
"""Testes do process_animation.py (unittest da stdlib).

Run with `uv run scripts/test_process_animation.py`.
"""

from __future__ import annotations

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

import motion_sheet
import process_animation

FIGURE = (40, 120, 200, 255)


def gif(path: Path, count: int, size: tuple[int, int] = (100, 80), step: int = 5, background: tuple[int, int, int, int] = (0, 0, 0, 0)) -> None:
    """Um quadrado de 20 px que anda `step` pixels por quadro."""
    frames = []
    for index in range(count):
        frame = Image.new("RGBA", size, background)
        left = 10 + index * step
        ImageDraw.Draw(frame).rectangle((left, 30, left + 19, 49), fill=FIGURE)
        frames.append(frame)
    frames[0].save(path, save_all=True, append_images=frames[1:], duration=120, loop=0, disposal=2)


class ProcessAnimationTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)
        self.raw = self.dir / "raw.gif"
        self.out = self.dir / "out" / "sheet.png"

    def run_main(self, *args: str) -> tuple[dict, Image.Image]:
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = process_animation.main(["--input", str(self.raw), "--out", str(self.out), *args])
        self.assertEqual(code, 0)
        with Image.open(self.out) as sheet:
            return json.loads(stdout.getvalue().splitlines()[-1]), sheet.copy()

    def test_frames_share_one_crop_so_the_movement_is_kept(self) -> None:
        gif(self.raw, 4)
        result, sheet = self.run_main("--frames", "4", "--trim", "--expect-alpha")
        # O quadrado (20) mais o que ele anda em três passos (15).
        self.assertEqual(result["animation"], {"frames": 4, "columns": 4, "rows": 1, "frameWidth": 35, "frameHeight": 20, "frameMs": 120})
        self.assertEqual(result["warnings"], [])
        self.assertEqual(sheet.size, (140, 20))
        lefts = [sheet.crop((index * 35, 0, index * 35 + 35, 20)).getchannel("A").getbbox()[0] for index in range(4)]
        self.assertEqual(lefts, [0, 5, 10, 15])

    def test_the_size_is_of_each_frame(self) -> None:
        gif(self.raw, 3)
        result, sheet = self.run_main("--frames", "3", "--trim", "--fit", "32x32", "--nearest")
        self.assertEqual((result["animation"]["frameWidth"], result["animation"]["frameHeight"]), (32, 32))
        self.assertEqual(sheet.size, (96, 32))
        self.assertEqual({alpha for _, alpha in sheet.getchannel("A").getcolors()}, {0, 255})

    def test_a_long_animation_wraps_into_rows_within_the_texture_limit(self) -> None:
        gif(self.raw, 16, size=(440, 440))
        result, sheet = self.run_main("--frames", "16")
        self.assertEqual((result["animation"]["columns"], result["animation"]["rows"]), (8, 2))
        self.assertLessEqual(max(sheet.size), process_animation.SHEET_SIDE)

    def test_a_sheet_over_the_limit_shrinks_every_frame_and_says_so(self) -> None:
        gif(self.raw, 9)
        result, sheet = self.run_main("--frames", "9", "--fit", "2000x2000")
        self.assertLessEqual(max(sheet.size), process_animation.SHEET_SIDE)
        self.assertIn("reduced from 2000x2000", result["warnings"][0])

    def test_opaque_frames_and_another_count_are_warned(self) -> None:
        gif(self.raw, 3, background=(255, 128, 0, 255))
        result, _ = self.run_main("--frames", "8", "--expect-alpha")
        self.assertEqual(result["warnings"], ["asked for 8 frames and got 3", "transparency was requested but 3 of 3 frames are fully opaque"])

    def redraw(self, shift: int) -> str:
        """A grade do GIF em outra resolução, com tudo deslocado `shift` px e o alpha como o gerador o deixa."""
        motion = self.dir / "motion.png"
        with contextlib.redirect_stdout(io.StringIO()) as stdout:
            motion_sheet.main([str(self.raw), str(motion)])
        self.assertEqual(json.loads(stdout.getvalue()), {"frames": 8, "columns": 4, "rows": 2, "width": 400, "height": 160})
        with Image.open(motion) as sheet:
            moved = ImageChops.offset(sheet.convert("RGBA"), shift, 0)
        moved.putalpha(moved.getchannel("A").point(lambda value: 254 if value else 3))
        path = self.dir / "redrawn.png"
        moved.resize((moved.width * 3 // 2, moved.height * 3 // 2), Image.Resampling.NEAREST).save(path)
        return str(path)

    def test_redrawn_frames_replace_the_gif_ones_without_the_faint_residue(self) -> None:
        gif(self.raw, 8)
        moving = self.dir / "moving.webp"
        result, sheet = self.run_main("--frames", "8", "--trim", "--redrawn", self.redraw(0), "--moving", str(moving))
        self.assertEqual(result["warnings"], [])
        # 20 px do quadrado mais 7 passos de 5, em 1,5x: sem o resíduo, que ocuparia a célula inteira.
        self.assertAlmostEqual(result["animation"]["frameWidth"], 82, delta=1)
        self.assertEqual({alpha for _, alpha in sheet.getchannel("A").getcolors()}, {0, 255})
        with Image.open(moving) as animated:
            self.assertEqual(animated.n_frames, 8)

    def test_a_redrawn_sheet_that_moved_the_character_is_dropped(self) -> None:
        gif(self.raw, 8)
        result, _ = self.run_main("--frames", "8", "--trim", "--redrawn", self.redraw(8))
        self.assertIn("moved the character in frame 1", result["warnings"][0])
        self.assertEqual(result["animation"]["frameWidth"], 55)

    def test_a_redrawn_sheet_in_another_proportion_or_broken_is_dropped(self) -> None:
        gif(self.raw, 8)
        path = Path(self.redraw(0))
        with Image.open(path) as sheet:
            stretched = sheet.resize((600, 400))
        stretched.save(path)
        result, _ = self.run_main("--frames", "8", "--trim", "--redrawn", str(path))
        self.assertIn("another proportion", result["warnings"][0])
        path.write_bytes(path.read_bytes()[:200])
        result, _ = self.run_main("--frames", "8", "--trim", "--redrawn", str(path))
        self.assertIn("could not be read", result["warnings"][0])
        self.assertEqual(result["animation"]["frameWidth"], 55)

    def test_pixel_art_moves_enlarged_and_the_still_frame_keeps_its_size(self) -> None:
        gif(self.raw, 3)
        moving, still = self.dir / "moving.webp", self.dir / "still.png"
        self.run_main("--frames", "3", "--trim", "--fit", "32x32", "--nearest", "--moving", str(moving), "--still", str(still))
        with Image.open(moving) as animated, Image.open(still) as frame:
            self.assertEqual((animated.size, frame.size), ((512, 512), (32, 32)))

    def test_the_grid_to_redraw_is_compact(self) -> None:
        grids = {count: process_animation.redraw_columns(count) for count in (2, 3, 4, 6, 8, 9, 12, 16)}
        self.assertEqual(grids, {2: 2, 3: 2, 4: 2, 6: 3, 8: 4, 9: 3, 12: 4, 16: 4})

    def test_a_still_image_is_refused(self) -> None:
        Image.new("RGBA", (10, 10), FIGURE).save(self.raw)
        with contextlib.redirect_stderr(io.StringIO()) as stderr:
            self.assertEqual(process_animation.main(["--input", str(self.raw), "--out", str(self.out), "--frames", "8"]), 1)
        self.assertIn("single frame", stderr.getvalue())
        self.assertFalse(self.out.exists())


if __name__ == "__main__":
    unittest.main()
