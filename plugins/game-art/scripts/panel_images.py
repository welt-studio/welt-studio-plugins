# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=12"]
# ///
"""Writes what the panel draws of each image: two SVG files around a WebP, and the pixels for a terminal.

An Svg element takes a limited number of characters, so each WebP is squeezed until its SVG fits.
Run with `uv run scripts/panel_images.py --max-chars 131072 --pixels-side 192
--picture PANEL.svg TILE.svg PIXELS.json SOURCE...`. The largest readable SOURCE is used;
an animated first SOURCE plays in the panel, and its first frame is the tile and the terminal pixels. Prints {"made": N, "failed": {PANEL: reason}} on the last line; one bad
picture does not stop the others.
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import io
import json
import os
import sys
from pathlib import Path

from PIL import Image

from process_animation import read_frames

# Lado máximo, em pixels, da imagem em destaque e da miniatura da grade.
PANEL_SIDE = 960
TILE_SIDE = 256
# Moldura da miniatura (4:3): todas com a mesma altura, para os nomes embaixo ficarem alinhados na grade.
TILE_FRAME = (256, 192)
# Teto da miniatura, em caracteres: a grade desenha várias de uma vez.
TILE_CHARS = 16_000
# Pixels da imagem por px de tela: 2 deixa nítido em tela de alta densidade.
DENSITY = 2
# Tentativas de qualidade antes de reduzir o tamanho.
QUALITIES = (85, 70)
# Numa animação todos os quadros dividem o mesmo limite, e em movimento a perda quase não se nota: melhor maior.
MOVING_QUALITIES = (50, 35)
MOVING_ALPHA_QUALITY = 50
# Lado máximo, em px de tela, em que a animação aparece, com quantos pixels tiver cabido.
MOVING_SIDE = 320
SHRINK = 0.85


def encode(frames: list[Image.Image], quality: int | None, frame_ms: int) -> bytes:
    """WebP com perda na qualidade pedida, ou sem perda (None); com vários quadros, animado em laço."""
    buffer = io.BytesIO()
    options: dict[str, object] = {"lossless": True} if quality is None else {"quality": quality}
    if len(frames) > 1:
        options |= {"alpha_quality": 100 if quality is None else MOVING_ALPHA_QUALITY, "save_all": True, "append_images": frames[1:], "duration": frame_ms, "loop": 0}
    frames[0].save(buffer, format="WEBP", **options)
    return buffer.getvalue()


def svg(data: bytes, size: tuple[int, int], frame: tuple[int, int] | None, shown: tuple[float, float] | None = None) -> str:
    """A imagem ocupando o SVG inteiro, ou centralizada na moldura. `shown`: o tamanho na tela, sem ele o da densidade."""
    width, height = frame or size
    screen_width, screen_height = shown or (width / DENSITY, height / DENSITY)
    # A imagem se encaixa na moldura sem distorcer: é o preserveAspectRatio padrão do SVG.
    encoded = base64.b64encode(data).decode("ascii")
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{screen_width:g}" height="{screen_height:g}" viewBox="0 0 {width} {height}">'
        f'<image href="data:image/webp;base64,{encoded}" width="{width}" height="{height}"/></svg>'
    )


def picture(source: Image.Image, side: int, max_chars: int, frame: tuple[int, int] | None = None) -> str:
    """A imagem em até `side` pixels: sem perda quando cabe (pixel art), senão com a melhor qualidade que couber."""
    return moving_picture([source], 0, side, max_chars, frame)


def moving_picture(sources: list[Image.Image], frame_ms: int, side: int, max_chars: int, frame: tuple[int, int] | None = None) -> str:
    images = [source.convert("RGBA") for source in sources]
    image = images[0]
    is_moving = len(images) > 1
    zoom = min(1.0, MOVING_SIDE / max(image.size))
    shown = (round(image.width * zoom), round(image.height * zoom)) if is_moving else None
    scale = min(1.0, side / max(image.size))
    while True:
        size = (max(1, round(image.width * scale)), max(1, round(image.height * scale)))
        current = images if size == image.size else [each.resize(size, Image.Resampling.LANCZOS) for each in images]
        for quality in (None, *(MOVING_QUALITIES if is_moving else QUALITIES)):
            text = svg(encode(current, quality, frame_ms), size, frame, shown)
            if len(text) <= max_chars:
                return text
        if size == (1, 1):
            raise ValueError(f"does not fit in {max_chars} characters")
        scale *= SHRINK


def pixels(images: list[Image.Image], side: int) -> str:
    """Os pixels para o terminal, em RGBA base64: a arte pequena no tamanho real, ou a maior reduzida até `side`."""
    exact = [image for image in images if max(image.size) <= side]
    image = (exact[0] if exact else largest(images)).convert("RGBA")
    if max(image.size) > side:
        scale = side / max(image.size)
        # Alpha pré-multiplicado: a cor escondida nos pixels transparentes não vaza para o contorno.
        size = (max(1, round(image.width * scale)), max(1, round(image.height * scale)))
        image = image.convert("RGBa").resize(size, Image.Resampling.BOX).convert("RGBA")
    return json.dumps({"width": image.width, "height": image.height, "rgba": base64.b64encode(image.tobytes()).decode("ascii")})


def largest(images: list[Image.Image]) -> Image.Image:
    """A maior das fontes; pixel art pequena ganha com o preview, que já vem ampliado sem borrar."""
    return max(images, key=lambda image: max(image.size))


def largest_readable(sources: list[Path]) -> Image.Image:
    """A maior fonte legível, decodificando só ela: o tamanho das outras vem do cabeçalho."""
    sizes: list[tuple[int, Path]] = []
    for path in sources:
        with contextlib.suppress(OSError), Image.open(path) as opened:
            sizes.append((max(opened.size), path))
    for _, path in sorted(sizes, key=lambda item: -item[0]):
        with contextlib.suppress(OSError), Image.open(path) as opened:
            return opened.copy()
    raise ValueError("no readable source")


def readable(sources: list[Path]) -> list[Image.Image]:
    images: list[Image.Image] = []
    for path in sources:
        try:
            with Image.open(path) as opened:
                opened.load()
                images.append(opened.copy())
        except OSError:
            continue
    if not images:
        raise ValueError("no readable source")
    return images


def animation(path: Path) -> tuple[list[Image.Image], int] | None:
    """Os quadros e a duração de cada um, quando a fonte é animada."""
    try:
        frames, frame_ms = read_frames(path)
    except OSError:
        return None
    return (frames, frame_ms) if len(frames) > 1 else None


def write(target: Path, text: str) -> None:
    # Troca atômica: o painel nunca lê um arquivo pela metade, nem com duas atualizações ao mesmo tempo.
    partial = target.with_name(f"{target.name}.{os.getpid()}.tmp")
    partial.write_text(text)
    partial.replace(target)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Writes the pictures the panel draws outside the terminal.")
    parser.add_argument("--max-chars", required=True, type=int)
    parser.add_argument("--picture", required=True, action="append", nargs="+", type=Path, metavar="PATH", help="PANEL.svg TILE.svg PIXELS.json SOURCE...")
    parser.add_argument("--pixels-side", required=True, type=int)
    args = parser.parse_args(argv)
    if any(len(paths) < 4 for paths in args.picture):
        parser.error("--picture takes PANEL.svg TILE.svg PIXELS.json SOURCE...")
    failed: dict[str, str] = {}
    for panel, tile, cells, *sources in args.picture:
        try:
            images = readable(sources)
            image = largest(images)
            write(tile, picture(image, TILE_SIDE, min(TILE_CHARS, args.max_chars), TILE_FRAME))
            moving = animation(sources[0])
            write(panel, moving_picture(*moving, PANEL_SIDE, args.max_chars) if moving else picture(image, PANEL_SIDE, args.max_chars))
            write(cells, pixels(images, args.pixels_side))
        except (OSError, ValueError) as error:
            failed[str(panel)] = str(error)
    print(json.dumps({"made": len(args.picture) - len(failed), "failed": failed}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
