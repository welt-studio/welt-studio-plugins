// A imagem no terminal: os pixels que o panel_images.py grava (pixels-x.json) viram as células de um Raster.

/** Lado máximo, em pixels, do que o script grava: dois por coluna num painel de 128 colunas. */
export const PIXELS_SIDE = 256

/** O teto do `source` de um Svg, em caracteres. */
export const SVG_SOURCE_LIMIT = 131072

export type Pixels = { width: number; height: number; rgba: Uint8Array }
export type Cells = { columns: number; rows: number; cells: string }

/**
 * O glifo de cada combinação de quadrantes pintados com a cor do texto; o resto da célula fica com a de fundo.
 * Os bits: 1 em cima à esquerda, 2 em cima à direita, 4 embaixo à esquerda, 8 embaixo à direita.
 */
const QUADRANTS = [...' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█'].map(glyph => glyph.charCodeAt(0))
/** Célula sem pixel visível: espaço, para o fundo do terminal aparecer. */
const BLANK = 0x20
/** A cor padrão do terminal, para pixel transparente. */
const DEFAULT_COLOR = 0x01000000
/** Alpha abaixo do qual o pixel conta como transparente. */
const ALPHA_VISIBLE = 128

type Color = readonly [number, number, number]
/** Um subpixel da célula; undefined quando transparente. */
type Sample = Color | undefined

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function base64Of(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/** Lê o pixels-x.json; undefined quando falta ou não confere. */
export function parsePixels(text: string | undefined): Pixels | undefined {
  if (text === undefined) return undefined
  try {
    const { width, height, rgba } = JSON.parse(text) as Record<string, unknown>
    if (typeof width !== 'number' || typeof height !== 'number' || typeof rgba !== 'string') return undefined
    const bytes = bytesOf(rgba)
    return bytes.length === width * height * 4 ? { width, height, rgba: bytes } : undefined
  } catch {
    return undefined
  }
}

/** A cor média de um retângulo da imagem, pesada pelo alpha; undefined quando a maior parte dele é transparente. */
function average(image: Pixels, left: number, top: number, right: number, bottom: number): Sample {
  const x0 = Math.min(image.width - 1, Math.floor(left))
  const y0 = Math.min(image.height - 1, Math.floor(top))
  const x1 = Math.min(image.width, Math.max(x0 + 1, Math.round(right)))
  const y1 = Math.min(image.height, Math.max(y0 + 1, Math.round(bottom)))
  let [r, g, b, a] = [0, 0, 0, 0]
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const index = (y * image.width + x) * 4
      const alpha = image.rgba[index + 3] ?? 0
      r += (image.rgba[index] ?? 0) * alpha
      g += (image.rgba[index + 1] ?? 0) * alpha
      b += (image.rgba[index + 2] ?? 0) * alpha
      a += alpha
    }
  }
  return a < ALPHA_VISIBLE * (x1 - x0) * (y1 - y0) ? undefined : [r / a, g / a, b / a]
}

function mean(colors: readonly Color[]): Color {
  const sum = colors.reduce<[number, number, number]>(([r, g, b], color) => [r + color[0], g + color[1], b + color[2]], [0, 0, 0])
  return [sum[0] / colors.length, sum[1] / colors.length, sum[2] / colors.length]
}

function spread(colors: readonly Color[], center: Color): number {
  return colors.reduce((total, [r, g, b]) => total + (r - center[0]) ** 2 + (g - center[1]) ** 2 + (b - center[2]) ** 2, 0)
}

const packed = ([r, g, b]: Color) => (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)

/** A célula que melhor representa quatro subpixels com duas cores: das divisões possíveis, a de menor erro. */
function cellOf(samples: readonly Sample[]): [glyph: number, foreground: number, background: number] {
  const visible = samples.filter((sample): sample is Color => sample !== undefined)
  if (visible.length === 0) return [BLANK, DEFAULT_COLOR, DEFAULT_COLOR]
  // Com transparência, o fundo da célula é o do terminal: sobra uma cor só, a do texto.
  if (visible.length < samples.length) {
    const mask = samples.reduce((bits, sample, index) => (sample ? bits | (1 << index) : bits), 0)
    return [QUADRANTS[mask] ?? BLANK, packed(mean(visible)), DEFAULT_COLOR]
  }
  const whole = mean(visible)
  let best = { error: spread(visible, whole), mask: 15, on: whole, off: whole }
  // A metade das máscaras basta: a outra metade são as mesmas divisões com as cores trocadas.
  for (let mask = 1; mask < 8; mask++) {
    const onColors = visible.filter((_, index) => mask & (1 << index))
    const offColors = visible.filter((_, index) => !(mask & (1 << index)))
    const [on, off] = [mean(onColors), mean(offColors)]
    const error = spread(onColors, on) + spread(offColors, off)
    if (error < best.error) best = { error, mask, on, off }
  }
  return [QUADRANTS[best.mask] ?? BLANK, packed(best.on), packed(best.off)]
}

/**
 * O maior tamanho em células que cabe em `maxColumns` por `maxRows`, e quanto a imagem cresce para isso. Arte menor que
 * o espaço cresce só por fatores inteiros, para cada pixel dela continuar um quadrado: uma célula tem o dobro da altura
 * da largura, então um pixel ocupa uma coluna por meia linha.
 */
export function cellSizeOf(image: Pixels, maxColumns: number, maxRows: number): { columns: number; rows: number; scale: number } {
  const room = Math.min(maxColumns / image.width, (maxRows * 2) / image.height)
  const scale = room >= 1 ? Math.floor(room) : room
  return { columns: Math.max(1, Math.floor(image.width * scale)), rows: Math.max(1, Math.ceil((image.height * scale) / 2)), scale }
}

/**
 * As células da imagem no maior tamanho que cabe em `maxColumns` por `maxRows`, com quatro subpixels por célula.
 */
export function rasterOf(image: Pixels, maxColumns: number, maxRows: number): Cells {
  const { columns, rows, scale } = cellSizeOf(image, maxColumns, maxRows)
  // Quanto da imagem cabe em meia coluna e em meia linha.
  const stepX = image.width / columns / 2
  const stepY = 1 / scale
  const words = new Uint32Array(columns * rows * 3)
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const samples = [0, 1, 2, 3].map(quadrant => {
        const left = (column * 2 + (quadrant % 2)) * stepX
        const top = (row * 2 + Math.floor(quadrant / 2)) * stepY
        // Numa altura ímpar, a metade de baixo da última linha está fora da imagem.
        return top >= image.height - 1e-6 ? undefined : average(image, left, top, left + stepX, top + stepY)
      })
      words.set(cellOf(samples), (row * columns + column) * 3)
    }
  }
  return { columns, rows, cells: base64Of(new Uint8Array(words.buffer)) }
}
