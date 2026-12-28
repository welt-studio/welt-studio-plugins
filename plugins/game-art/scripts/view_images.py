# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow>=12", "textual-image>=0.14.4,<0.15"]
# ///
"""Shows the real images of a game-art run in the terminal, beside Claude Code or over it.

Uses sixel (Windows Terminal, WezTerm, foot...) or the kitty protocol, whichever the terminal
answers to, and coloured half blocks where it has neither.

FOLDER is the exchange with the mod, private to this viewer and removed when it ends. The mod names its files:
  --show  written by the mod: {"title", "runDir", "images": [{"variant", "label", "isChosen", "sources"}]}
  --open  written here: this process id, while the viewer is up
  --pick  written here: {"seq", "runDir", "variant"}, the option the person asked to save

With --once any key ends it; otherwise it redraws whenever the --show file changes, until q, Esc or the
end of the process given in --owner.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import logging
import os
import select
import shutil
import signal
import sys
import termios
import tty
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from PIL import Image
from rich.console import Console, ConsoleOptions, RenderableType, RenderResult
from rich.measure import Measurement
from rich.table import Table
from rich.text import Text

from panel_images import largest_readable, write
from process_image import ALPHA_EMPTY

POLL_SECONDS = 0.15
# Linhas do título e do rodapé, com uma de folga: na última, o terminal rolaria a imagem.
FRAME_ROWS = 4
QUIT_KEYS = ("q", "Q", "\x1b", "\x03", "")


@dataclass(frozen=True)
class Exchange:
    """Os arquivos por onde o mod e o visualizador conversam."""

    show: Path
    open: Path
    pick: Path


@dataclass(frozen=True)
class Shown:
    variant: str
    label: str
    is_chosen: bool
    image: Image.Image


@dataclass(frozen=True)
class Request:
    title: str
    run_dir: str
    images: tuple[Shown, ...]

    def can_pick(self, key: str) -> bool:
        return any(shown.variant == key and not shown.is_chosen for shown in self.images)


def clean(image: Image.Image) -> Image.Image:
    """Sem o resíduo do gerador, que sobre fundo escuro viraria uma mancha preta."""
    if image.mode != "RGBA":
        return image
    copy = image.copy()
    copy.putalpha(copy.getchannel("A").point(lambda alpha: 0 if alpha < ALPHA_EMPTY else alpha))
    return copy


def read_request(show: Path) -> Request:
    data = json.loads(show.read_text())
    images: list[Shown] = []
    for item in data["images"]:
        # Uma opção sem arquivo legível fica de fora; as outras aparecem.
        with contextlib.suppress(ValueError):
            image = clean(largest_readable([Path(source) for source in item["sources"]]))
            images.append(Shown(item["variant"], item["label"], item["isChosen"], image))
    return Request(data["title"], data["runDir"], tuple(images))


class Fit:
    """A imagem no maior tamanho que cabe em `columns` por `rows`, centralizada na largura."""

    def __init__(self, image: RenderableType, columns: int, rows: int) -> None:
        self.image = image
        self.columns = columns
        self.rows = rows

    def __rich_console__(self, console: Console, options: ConsoleOptions) -> RenderResult:
        room = options.update(width=self.columns, height=self.rows)
        width = Measurement.get(console, room, self.image).maximum
        # A imagem é desenhada a partir do cursor: uma coluna vazia à esquerda a centraliza, um alinhamento não.
        row = Table.grid()
        row.add_column(width=(self.columns - width) // 2)
        row.add_column(width=width)
        row.add_row("", self.image)
        yield from console.render(row, room)

    def __rich_measure__(self, console: Console, options: ConsoleOptions) -> Measurement:
        return Measurement(self.columns, self.columns)


def is_stacked(sizes: list[tuple[int, int]], columns: int, rows: int) -> bool:
    """Se uma embaixo da outra as imagens ficam maiores do que lado a lado; a linha vale duas colunas de altura."""
    count = len(sizes)

    def scale(width: float, height: float) -> float:
        return min(min(width / image_width, height / image_height) for image_width, image_height in sizes)

    return count > 1 and scale(columns, rows * 2 / count) > scale(columns / count, rows * 2)


def page(request: Request, columns: int, rows: int, hint: str) -> Table:
    # Importar o renderable consulta o terminal: só aqui, com a tela já nossa.
    from textual_image.renderable import HalfcellImage, Image as TerminalImage

    room = max(1, rows - FRAME_ROWS)
    stacked = is_stacked([shown.image.size for shown in request.images], columns, room)
    # De cada imagem saem o rótulo e a linha em branco que o desenho deixa embaixo.
    image_rows = max(1, (room // len(request.images) if stacked else room) - 2)
    image_columns = max(1, columns if stacked else columns // len(request.images) - 1)
    grid = Table.grid(expand=True)
    labels = [Text(shown.label, style="bold green" if shown.is_chosen else "bold") for shown in request.images]
    pictures = [Fit(TerminalImage(shown.image, width="auto", height="auto"), image_columns, image_rows) for shown in request.images]
    for _ in range(1 if stacked else len(request.images)):
        grid.add_column(ratio=1, justify="center")
    if stacked:
        for label, picture in zip(labels, pictures, strict=True):
            grid.add_row(label)
            grid.add_row(picture)
    else:
        grid.add_row(*labels)
        grid.add_row(*pictures)
    if TerminalImage is HalfcellImage:
        hint += " · this terminal draws no real images, so these are coloured cells"
    whole = Table.grid(expand=True)
    whole.add_row(Text(request.title, style="dim"))
    whole.add_row(grid)
    whole.add_row(Text(hint, style="dim"))
    return whole


def hint_of(request: Request, is_once: bool) -> str:
    if is_once:
        return "press any key to go back"
    keys = [shown.variant for shown in request.images if request.can_pick(shown.variant)]
    return " · ".join([*([f"{' / '.join(keys)} saves that option into the project"] if keys else []), "q closes"])


@contextlib.contextmanager
def keys() -> Iterator[int]:
    """O teclado sem eco nem espera pelo Enter; o que sobrar digitado não vaza para o prompt."""
    fd = sys.stdin.fileno()
    before = termios.tcgetattr(fd)
    try:
        tty.setcbreak(fd)
        termios.tcflush(fd, termios.TCIFLUSH)
        yield fd
    finally:
        termios.tcsetattr(fd, termios.TCSAFLUSH, before)


def read_key(fd: int) -> str | None:
    """A tecla apertada, ou None quando nada chegou; "" quando o terminal fechou."""
    if not select.select([fd], [], [], POLL_SECONDS)[0]:
        return None
    pressed = os.read(fd, 32).decode(errors="ignore")
    # Setas e mouse chegam como uma sequência que começa com Esc: não são o Esc sozinho.
    return None if len(pressed) > 1 and pressed.startswith("\x1b") else pressed[:1]


def run(exchange: Exchange, request: Request, owner: int | None, is_once: bool) -> None:
    console = Console()
    show = exchange.show
    seen = show.stat().st_mtime_ns
    drawn: tuple[Request, tuple[int, int]] | None = None
    seq = 0
    with console.screen(hide_cursor=True):
        while owner is None or Path(f"/proc/{owner}").exists():
            size = (console.width, console.height)
            if drawn != (request, size):
                console.clear()
                console.print(page(request, *size, hint_of(request, is_once)), end="")
                drawn = (request, size)
            with keys() as fd:
                key = read_key(fd)
                while key is None and (console.width, console.height) == size and show.stat().st_mtime_ns == seen:
                    if owner is not None and not Path(f"/proc/{owner}").exists():
                        return
                    key = read_key(fd)
            if key is not None and (is_once or key in QUIT_KEYS):
                return
            if key is not None and request.can_pick(key):
                seq += 1
                write(exchange.pick, json.dumps({"seq": seq, "runDir": request.run_dir, "variant": key}))
            changed = show.stat().st_mtime_ns
            if changed != seen:
                # Um arquivo pela metade não é lido: a próxima volta tenta de novo.
                with contextlib.suppress(ValueError):
                    latest = read_request(show)
                    seen = changed
                    request = latest if latest.images else request


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Shows the real images of a game-art run in the terminal.")
    parser.add_argument("folder", type=Path)
    for role in ("show", "open", "pick"):
        parser.add_argument(f"--{role}", required=True, help="name of this file of the exchange in the folder")
    parser.add_argument("--owner", type=int, help="end when this process does")
    parser.add_argument("--once", action="store_true", help="end at any key")
    args = parser.parse_args(argv)
    # Fechar a janela manda SIGHUP: sair pelo caminho normal, para a pasta de troca não ficar para trás.
    for name in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(name, lambda *_: sys.exit(0))
    # Um terminal que não responde à consulta cai nas células; o aviso da biblioteca só sujaria a tela.
    logging.getLogger("textual_image").setLevel(logging.ERROR)
    exchange = Exchange(show=args.folder / args.show, open=args.folder / args.open, pick=args.folder / args.pick)
    try:
        request = read_request(exchange.show)
        if not request.images:
            print("no readable image", file=sys.stderr)
            return 1
        write(exchange.open, str(os.getpid()))
        with contextlib.suppress(KeyboardInterrupt, FileNotFoundError):
            run(exchange, request, args.owner, args.once)
        return 0
    finally:
        shutil.rmtree(args.folder, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
