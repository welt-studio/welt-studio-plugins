# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=12"]
# ///
"""Turns one animated GIF from the Codex generator into a game-ready PNG sprite sheet.

Every frame goes through the same crop and the same scale, so the character does not jump
between frames. Cells are equal, filled left to right and top to bottom. Writes the sheet to
--out and prints {"width": W, "height": H, "warnings": [...], "animation": {"frames": N,
"columns": C, "rows": R, "frameWidth": W, "frameHeight": H, "frameMs": MS}} on the last line.

With --redrawn, the frames come from the sheet Codex redrew over the grid of motion_sheet.py; the GIF still says
the timing and where the character must be, and wins when the redrawn sheet is unreadable, stretched or moved it.

Run with `uv run scripts/process_animation.py --input raw.gif --out sheet.png ...`.
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageSequence

from process_image import ALPHA_EMPTY, ALPHA_SOLID, fit, has_transparency, parse_size, preview

# Lado máximo da folha: o que qualquer GPU de celular carrega como uma textura só.
SHEET_SIDE = 4096


# Lado maior por lado menor da grade a redesenhar: perto do que o gerador desenha sem cortar.
REDRAW_RATIO = 2
# Quanto a proporção da célula redesenhada pode diferir da do quadro: mais que isso, a folha veio esticada.
STRETCH = 0.04
# Quanto, do lado da célula, o contorno do personagem pode sair do lugar ao ser redesenhado.
DRIFT = 0.04
# O gerador deixa o corpo quase opaco: a partir daqui o pixel vira opaco de vez.
ALPHA_FULL = 240


def read_frames(path: Path) -> tuple[list[Image.Image], int]:
    """Os quadros em RGBA e a duração de cada um (a mediana, em ms)."""
    frames: list[Image.Image] = []
    durations: list[int] = []
    with Image.open(path) as source:
        for frame in ImageSequence.Iterator(source):
            # A conversão carrega o quadro, e só então um WebP diz a duração dele.
            frames.append(frame.convert("RGBA"))
            durations.append(int(frame.info.get("duration") or 0))
    return frames, round(statistics.median(durations))


def trim_together(frames: list[Image.Image]) -> list[Image.Image]:
    """Apara a borda vazia em comum: o mesmo recorte em todos, para a posição entre quadros não mudar."""
    union = frames[0].getchannel("A")
    for frame in frames[1:]:
        union = ImageChops.lighter(union, frame.getchannel("A"))
    box = union.getbbox()
    return [frame.crop(box) for frame in frames] if box else frames


def redraw_columns(count: int) -> int:
    """As colunas da grade que o Codex redesenha: poucas células vazias e, no empate, a mais quadrada."""

    def cost(columns: int) -> tuple[int, int]:
        rows = math.ceil(count / columns)
        return columns * rows - count, abs(columns - rows)

    def is_drawable(columns: int) -> bool:
        rows = math.ceil(count / columns)
        return columns >= rows and columns <= REDRAW_RATIO * rows

    return min(filter(is_drawable, range(1, count + 1)), key=cost)


def settle_alpha(image: Image.Image) -> Image.Image:
    alpha = image.getchannel("A").point(lambda value: 0 if value < ALPHA_EMPTY else 255 if value >= ALPHA_FULL else value)
    image.putalpha(alpha)
    return image


def cut(sheet: Image.Image, count: int) -> list[Image.Image]:
    columns = redraw_columns(count)
    width = sheet.width / columns
    height = sheet.height / math.ceil(count / columns)
    size = (round(width), round(height))
    corners = [(round(index % columns * width), round(index // columns * height)) for index in range(count)]
    return [settle_alpha(sheet.crop((left, top, left + size[0], top + size[1]))) for left, top in corners]


def outline(frame: Image.Image) -> tuple[float, ...] | None:
    """A caixa do que está desenhado, em fração do quadro."""
    box = frame.getchannel("A").point(lambda value: 255 if value >= ALPHA_SOLID else 0).getbbox()
    return box and (box[0] / frame.width, box[1] / frame.height, box[2] / frame.width, box[3] / frame.height)


def redrawn_frames(path: Path, originals: list[Image.Image]) -> list[Image.Image]:
    """Os quadros da folha redesenhada; ValueError com o motivo quando ela não serve no lugar dos do GIF."""
    try:
        with Image.open(path) as sheet:
            frames = cut(sheet.convert("RGBA"), len(originals))
    except OSError as error:
        raise ValueError(f"the redrawn sheet could not be read ({error})") from error
    width, height = frames[0].size
    stretch = (width / height) / (originals[0].width / originals[0].height)
    if abs(stretch - 1) > STRETCH:
        raise ValueError(f"the redrawn sheet came in another proportion (cells of {width}x{height})")
    moved = drifted(originals, frames)
    if moved is not None:
        raise ValueError(f"the redrawn sheet moved the character in frame {moved}")
    return frames


def drifted(originals: list[Image.Image], redrawn: list[Image.Image]) -> int | None:
    """O número do primeiro quadro que saiu do lugar, contando de 1."""
    for number, (before, after) in enumerate(zip(originals, redrawn, strict=True), start=1):
        old, new = outline(before), outline(after)
        if (old is None) != (new is None):
            return number
        if old and new and max(abs(a - b) for a, b in zip(old, new, strict=True)) > DRIFT:
            return number
    return None


def limit(frames: list[Image.Image], resample: Image.Resampling) -> list[Image.Image]:
    """Reduz os quadros, todos juntos, quando nem a melhor grade cabe em SHEET_SIDE."""
    width, height = frames[0].size
    # Numa grade quase quadrada, cada lado tem no máximo isto de quadros.
    per_side = math.ceil(math.sqrt(len(frames)))
    scale = min(1.0, SHEET_SIDE / (width * per_side), SHEET_SIDE / (height * per_side))
    if scale == 1.0:
        return frames
    size = (max(1, int(width * scale)), max(1, int(height * scale)))
    return [frame.resize(size, resample) for frame in frames]


def columns_for(count: int, width: int) -> int:
    """Uma linha só quando cabe; senão, o menor número de linhas, com elas o mais cheias possível."""
    rows = math.ceil(count / max(1, SHEET_SIDE // width))
    return math.ceil(count / rows)


def grid(frames: list[Image.Image], columns: int) -> Image.Image:
    width, height = frames[0].size
    sheet = Image.new("RGBA", (width * columns, height * math.ceil(len(frames) / columns)), (0, 0, 0, 0))
    for index, frame in enumerate(frames):
        sheet.paste(frame, (index % columns * width, index // columns * height))
    return sheet


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Turns one animated GIF into a PNG sprite sheet.")
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--frames", required=True, type=int, help="how many frames were asked for; another count is a warning")
    parser.add_argument("--redrawn", type=Path, help="the sheet Codex redrew from motion_sheet.py; its frames replace the GIF ones")
    parser.add_argument("--moving", type=Path, help="also write the finished frames as an animated WebP here, enlarged like the preview in pixel art")
    parser.add_argument("--still", type=Path, help="also write the first finished frame here")
    parser.add_argument("--trim", action="store_true", help="crop the transparent border all frames share")
    parser.add_argument("--fit", type=parse_size, help="final size of each frame, WIDTHxHEIGHT")
    parser.add_argument("--fit-mode", choices=("contain", "cover"), default="contain")
    parser.add_argument("--preview", type=Path, help="also write a contact sheet of at most 512 px here")
    parser.add_argument("--expect-alpha", action="store_true", help="warn when a frame has no transparency")
    parser.add_argument("--nearest", action="store_true", help="pixel art: nearest-neighbour scaling")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if not args.input.is_file():
        print(f"input not found: {args.input}", file=sys.stderr)
        return 1
    frames, frame_ms = read_frames(args.input)
    if len(frames) < 2:
        print("the generated image is not animated: it has a single frame", file=sys.stderr)
        return 1

    warnings: list[str] = []
    if len(frames) != args.frames:
        warnings.append(f"asked for {args.frames} frames and got {len(frames)}")
    if args.redrawn is not None:
        try:
            frames = redrawn_frames(args.redrawn, frames)
        except ValueError as error:
            warnings.append(f"{error}: kept the frames of the GIF")
    opaque = sum(not has_transparency(frame) for frame in frames)
    if args.expect_alpha and opaque:
        warnings.append(f"transparency was requested but {opaque} of {len(frames)} frames are fully opaque")

    resample = Image.Resampling.NEAREST if args.nearest else Image.Resampling.LANCZOS
    if args.trim:
        frames = trim_together(frames)
    if args.fit is not None:
        frames = [fit(frame, args.fit, args.fit_mode, resample) for frame in frames]
    asked = frames[0].size
    frames = limit(frames, resample)
    width, height = frames[0].size
    if frames[0].size != asked:
        warnings.append(f"each frame was reduced from {asked[0]}x{asked[1]} to {width}x{height} so the sheet fits in {SHEET_SIDE} px")

    columns = columns_for(len(frames), width)
    sheet = grid(frames, columns)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(args.out, format="PNG")
    if args.preview is not None:
        args.preview.parent.mkdir(parents=True, exist_ok=True)
        preview(grid(frames, math.ceil(math.sqrt(len(frames)))), args.nearest).save(args.preview, format="PNG")
    if args.moving is not None:
        args.moving.parent.mkdir(parents=True, exist_ok=True)
        shown = [preview(frame, True) for frame in frames] if args.nearest else frames
        shown[0].save(args.moving, format="WEBP", save_all=True, append_images=shown[1:], duration=frame_ms, loop=0, lossless=True)
    if args.still is not None:
        args.still.parent.mkdir(parents=True, exist_ok=True)
        frames[0].save(args.still, format="PNG")
    animation = {"frames": len(frames), "columns": columns, "rows": sheet.height // height, "frameWidth": width, "frameHeight": height, "frameMs": frame_ms}
    print(json.dumps({"width": sheet.width, "height": sheet.height, "warnings": warnings, "animation": animation}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
