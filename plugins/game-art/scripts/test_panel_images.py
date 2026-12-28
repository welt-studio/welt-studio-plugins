# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=12"]
# ///
"""Testes do panel_images.py (unittest da stdlib).

Run with `uv run scripts/test_panel_images.py`.
"""

from __future__ import annotations

import base64
import contextlib
import io
import json
import re
import tempfile
import unittest
from pathlib import Path

from PIL import Image

import panel_images

LIMIT = 131072


def drawn(text: str) -> Image.Image:
    """A imagem de dentro do SVG."""
    match = re.search(r"base64,([^\"]+)", text)
    assert match is not None
    return Image.open(io.BytesIO(base64.b64decode(match.group(1))))


class Picture(unittest.TestCase):
    def test_pixel_art_is_lossless_and_keeps_transparency(self) -> None:
        image = Image.new("RGBA", (64, 32), (40, 120, 200, 255))
        image.putpixel((0, 0), (0, 0, 0, 0))
        result = drawn(panel_images.picture(image, 960, LIMIT))
        self.assertEqual((result.format, result.size), ("WEBP", (64, 32)))
        self.assertEqual(result.convert("RGBA").getpixel((0, 0))[3], 0)
        self.assertEqual(result.convert("RGBA").getpixel((5, 5)), (40, 120, 200, 255))

    def test_a_large_image_shrinks_to_the_side_and_is_drawn_at_half_the_pixels(self) -> None:
        text = panel_images.picture(Image.new("RGB", (1920, 1080)), 960, LIMIT)
        self.assertEqual(drawn(text).size, (960, 540))
        self.assertIn('width="480" height="270" viewBox="0 0 960 540"', text)

    def test_a_framed_picture_always_takes_the_same_room(self) -> None:
        for size in ((1920, 1080), (300, 300), (100, 400)):
            text = panel_images.picture(Image.new("RGB", size), 256, LIMIT, (256, 192))
            self.assertIn('width="128" height="96" viewBox="0 0 256 192"', text)

    def test_an_animation_plays_and_fits(self) -> None:
        frames = [Image.new("RGBA", (64, 64), (shade, 0, 0, 255)) for shade in (0, 120, 240)]
        text = panel_images.moving_picture(frames, 100, 960, LIMIT)
        self.assertLessEqual(len(text), LIMIT)
        data = base64.b64decode(text.split("base64,")[1].split('"')[0])
        with Image.open(io.BytesIO(data)) as moving:
            self.assertEqual(moving.n_frames, 3)

    def test_a_heavy_animation_loses_pixels_and_not_its_size_on_screen(self) -> None:
        frames = [Image.effect_noise((400, 200), 60 + shade).convert("RGBA") for shade in range(4)]
        text = panel_images.moving_picture(frames, 100, 960, 40_000)
        self.assertLessEqual(len(text), 40_000)
        self.assertIn('width="320" height="160"', text)

    def test_the_speed_of_a_webp_animation_is_kept(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "moving.webp"
            frames = [Image.new("RGBA", (16, 16), (shade, 0, 0, 255)) for shade in (0, 120, 240)]
            frames[0].save(path, save_all=True, append_images=frames[1:], duration=120, loop=0, lossless=True)
            moving = panel_images.animation(path)
            self.assertEqual(moving and moving[1], 120)

    def test_noise_shrinks_until_it_fits_and_keeps_the_aspect(self) -> None:
        text = panel_images.picture(Image.effect_noise((512, 256), 120).convert("RGB"), 960, 20_000)
        width, height = drawn(text).size
        self.assertLessEqual(len(text), 20_000)
        self.assertLess(width, 512)
        self.assertAlmostEqual(width / height, 2, delta=0.05)


class Pixels(unittest.TestCase):
    def test_small_art_keeps_its_real_pixels_instead_of_the_enlarged_preview(self) -> None:
        art = Image.new("RGBA", (2, 1), (255, 0, 0, 255))
        art.putpixel((1, 0), (0, 0, 0, 0))
        answer = json.loads(panel_images.pixels([art.resize((512, 256)), art], 192))
        self.assertEqual((answer["width"], answer["height"]), (2, 1))
        self.assertEqual(list(base64.b64decode(answer["rgba"])), [255, 0, 0, 255, 0, 0, 0, 0])

    def test_a_large_image_shrinks_to_the_side(self) -> None:
        answer = json.loads(panel_images.pixels([Image.new("RGB", (1000, 500))], 192))
        self.assertEqual((answer["width"], answer["height"]), (192, 96))
        self.assertEqual(len(base64.b64decode(answer["rgba"])), 192 * 96 * 4)


class Main(unittest.TestCase):
    def test_takes_the_largest_readable_source_and_one_failure_does_not_stop_the_others(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "broken.png").write_text("not a png")
            Image.new("RGB", (8, 8)).save(root / "small.png")
            Image.new("RGB", (32, 32)).save(root / "big.png")
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                code = panel_images.main([
                    "--max-chars", str(LIMIT), "--pixels-side", "192",
                    "--picture", *(str(root / name) for name in ("a.svg", "ta.svg", "a.json", "broken.png", "gone.png")),
                    "--picture", *(str(root / name) for name in ("b.svg", "tb.svg", "b.json", "gone.png", "small.png", "big.png")),
                ])
            answer = json.loads(stdout.getvalue())
            self.assertEqual((code, answer["made"], len(answer["failed"])), (0, 1, 1))
            self.assertEqual(sorted(path.name for path in root.glob("*.svg*")), ["b.svg", "tb.svg"])
            self.assertEqual(drawn((root / "b.svg").read_text()).size, (32, 32))


if __name__ == "__main__":
    unittest.main()
