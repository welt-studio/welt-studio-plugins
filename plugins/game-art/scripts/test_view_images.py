# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow>=12", "textual-image>=0.14.4,<0.15"]
# ///
"""Testes do view_images.py (unittest da stdlib).

Run with `uv run scripts/test_view_images.py`.
"""

from __future__ import annotations

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

import view_images


def option(variant: str, *sources: Path, is_chosen: bool = False) -> dict[str, object]:
    return {"variant": variant, "label": f"option {variant}", "isChosen": is_chosen, "sources": [str(source) for source in sources]}


class ReadRequest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def show(self, *images: dict[str, object]) -> None:
        (self.folder / "show.json").write_text(json.dumps({"title": "hero", "runDir": "/run", "images": images}))

    def test_takes_the_largest_source_of_each_option_and_skips_the_missing_ones(self) -> None:
        small, big = self.folder / "small.png", self.folder / "big.png"
        Image.new("RGB", (8, 8)).save(small)
        Image.new("RGB", (32, 16)).save(big)
        self.show(option("a", small, big), option("b", self.folder / "gone.png"))
        request = view_images.read_request(self.folder / "show.json")
        self.assertEqual([(shown.variant, shown.image.size) for shown in request.images], [("a", (32, 16))])

    def test_only_an_option_not_saved_yet_can_be_picked(self) -> None:
        image = self.folder / "x.png"
        Image.new("RGB", (8, 8)).save(image)
        self.show(option("a", image, is_chosen=True), option("b", image))
        request = view_images.read_request(self.folder / "show.json")
        self.assertEqual([request.can_pick(key) for key in "abc"], [False, True, False])
        self.assertEqual(view_images.hint_of(request, False), "b saves that option into the project · q closes")

    def test_nothing_readable_exits_with_1_and_removes_the_folder(self) -> None:
        folder = self.folder / "exchange"
        folder.mkdir()
        (folder / "show.json").write_text(json.dumps({"title": "x", "runDir": "/run", "images": [option("a", Path("/gone.png"))]}))
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            self.assertEqual(view_images.main([str(folder), "--show", "show.json", "--open", "open", "--pick", "pick.json"]), 1)
        self.assertEqual((stdout.getvalue(), stderr.getvalue()), ("", "no readable image\n"))
        self.assertFalse(folder.exists())


class Drawing(unittest.TestCase):
    def test_images_are_stacked_only_when_that_makes_them_larger(self) -> None:
        square, wide = (100, 100), (1600, 900)
        self.assertFalse(view_images.is_stacked([square, square], 190, 45))
        self.assertTrue(view_images.is_stacked([wide, wide], 85, 50))
        self.assertFalse(view_images.is_stacked([wide], 85, 50))

    def test_invisible_noise_is_dropped_and_the_art_kept(self) -> None:
        image = Image.new("RGBA", (2, 1), (0, 0, 0, 9))
        image.putpixel((1, 0), (10, 20, 30, 200))
        cleaned = view_images.clean(image)
        self.assertEqual([cleaned.getpixel((x, 0))[3] for x in range(2)], [0, 200])


if __name__ == "__main__":
    unittest.main()
