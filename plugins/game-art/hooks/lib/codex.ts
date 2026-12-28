// O prompt e o argv do `codex exec`, que gera a imagem com a ferramenta embutida do Codex (login do ChatGPT, sem API key).

import { ENGINE_LABELS } from './engine'
import type { Engine } from './engine'
import { KIND_SPECS } from './kinds'
import type { AssetRequest } from './request'

/** Fundo chapado da pixel art, recortado depois pelo process_image.py (recebe a cor por argumento). */
export const CHROMA_HEX = 'FF00FF'

export type Background = 'chroma' | 'native' | 'opaque'

export function backgroundOf(request: AssetRequest): Background {
  if (!request.transparent) return 'opaque'
  // O GIF já vem com transparência de um bit, sem a borda suave que obriga a pixel art ao chroma.
  if (request.animation) return 'native'
  return request.pixelArt ? 'chroma' : 'native'
}

const BACKGROUND_RULES: Record<Background, string> = {
  chroma: `Background: perfectly flat solid pure magenta #${CHROMA_HEX} everywhere (no gradient, no vignette, no glow, no shadow, no floor line). Never use magenta inside the asset itself.`,
  native: 'Call the image tool with transparent_background set to true. Nothing behind the asset: no backdrop, no shadow, no floor.',
  opaque: 'The image is fully opaque and fills the whole canvas.',
}

/** A opção do Codex que libera GIF na ferramenta de imagem (experimental, desligada por padrão). */
const ANIMATION_FEATURE = 'image_generation_animation'

const ANIMATION_RULES = [
  'Animation: one simple looping movement; the last frame leads back into the first.',
  'Every frame shows the same character, at the same scale, standing on the same spot, with the whole movement inside the canvas and no camera movement.',
  'The still preview of the GIF may show a solid backdrop: that is not an error, so never generate again because of it.',
].join(' ')

function ratio(width: number, height: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
  const divisor = gcd(width, height)
  return `${width / divisor}:${height / divisor}`
}

/** `output`: o nome do arquivo que o Codex grava no diretório do run. */
export function buildPrompt(request: AssetRequest, engine: Engine, output: string): string {
  const style = [request.style, request.pixelArt ? 'crisp pixel art with hard pixel edges, no anti-aliasing, no blur, limited palette' : '']
    .filter(Boolean)
    .join('; ')
  const lines = [
    'Use your built-in image generation tool (do not write code and do not call any image API script).',
    `Use case: production game asset for a ${ENGINE_LABELS[engine]} game.`,
    `Asset type: ${request.kind}.`,
    `Subject: ${request.prompt}`,
    style ? `Style: ${style}.` : '',
    KIND_SPECS[request.kind].rules,
    request.animation
      ? `Set the image tool's gif option to {"frame_count": ${request.animation.frames}, "frame_duration_ms": ${request.animation.frameMs}}. ${ANIMATION_RULES}`
      : '',
    request.references.length > 0
      ? `The attached images are references: pass them to the image tool as referenced images and match their character design, palette and rendering exactly.`
      : '',
    request.size ? `Compose for a ${ratio(request.size.width, request.size.height)} aspect ratio.` : '',
    BACKGROUND_RULES[backgroundOf(request)],
    'Constraints: no text, no labels, no logos or trademarks, no watermark.',
    `Save the result${request.animation ? ', an unmodified copy of the GIF,' : ''} in the current directory as ${output} and print its path.`,
  ]
  return lines.filter(Boolean).join('\n')
}

/** A tira que o motion_sheet.py monta: quantos quadros o GIF tem de fato, a grade e o tamanho dela. */
export type Grid = { frames: number; columns: number; rows: number; width: number; height: number }

/** O pedido para redesenhar em qualidade cheia os quadros de uma animação, sem mexer no movimento. */
export function buildRedrawPrompt(request: AssetRequest, grid: Grid, output: string): string {
  const lines = [
    'Use your built-in image generation tool (do not write code and do not call any image API script).',
    `Edit task: redraw the first attached image, a sprite sheet of ${grid.frames} animation frames in a grid of ${grid.columns} columns by ${grid.rows} rows, at the highest quality.`,
    `What the animation shows: ${request.prompt}`,
    request.style ? `Style: ${request.style}.` : '',
    'The other attached images are the finished art of the subject: the target for its design, colours, line work and rendering in every cell. The sprite sheet only gives the movement. Pass all of them to the image tool as referenced images, the sprite sheet first.',
    'Keep exactly: the grid with equal cells, the pose in each cell, the position and the scale of the subject inside each cell, and the order of the frames.',
    'Change only the rendering quality: clean smooth outlines, full colour shading, crisp details, the design of the finished art in every cell.',
    `Constraints: no grid lines, no borders, no numbers, no text, no watermark. Canvas aspect ratio ${ratio(grid.width, grid.height)}, as large as possible.`,
    BACKGROUND_RULES[backgroundOf(request)],
    `Save the result in the current directory as ${output} and print its path.`,
  ]
  return lines.filter(Boolean).join('\n')
}

/**
 * O prompt vai pelo stdin (`-`), porque `-i` aceita vários arquivos e engoliria um prompt posicional depois dele.
 * `--ephemeral` não grava o rollout da sessão (3 a 4 MB por imagem, com o PNG em base64); `--json` dá o thread id.
 */
export function codexArgv(runDir: string, request: Pick<AssetRequest, 'references' | 'animation'>, model: string): string[] {
  return [
    'codex',
    'exec',
    '--skip-git-repo-check',
    '--ephemeral',
    '--json',
    '-s',
    'workspace-write',
    '-C',
    runDir,
    ...(model ? ['-m', model] : []),
    ...(request.animation ? ['--enable', ANIMATION_FEATURE] : []),
    '-',
    ...request.references.flatMap(path => ['-i', path]),
  ]
}

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function events(stdout: string): Record<string, unknown>[] {
  return stdout.split('\n').flatMap(line => {
    try {
      const parsed: unknown = JSON.parse(line)
      return typeof parsed === 'object' && parsed !== null ? [parsed as Record<string, unknown>] : []
    } catch {
      return []
    }
  })
}

/** O id do thread (evento `thread.started`), só quando tem forma de UUID: ele vira nome de pasta a apagar. */
export function threadIdOf(stdout: string): string | undefined {
  const started = events(stdout).find(event => event.type === 'thread.started')
  const id = started?.thread_id
  return typeof id === 'string' && THREAD_ID.test(id) ? id : undefined
}

/** O que o Codex disse (mensagens do agente e erros), para explicar uma geração que não saiu. */
export function codexSaid(stdout: string): string[] {
  return events(stdout).flatMap(event => {
    const item = event.item as Record<string, unknown> | undefined
    if (item?.type === 'agent_message' && typeof item.text === 'string') return [item.text]
    // Avisos chegam como item de erro com `severity: "warning"`: não explicam uma falha.
    if (item?.type === 'error' && item.severity !== 'warning' && typeof item.message === 'string') return [item.message]
    if (typeof event.message === 'string') return [event.message]
    const error = event.error as Record<string, unknown> | undefined
    return typeof error?.message === 'string' ? [error.message] : []
  })
}

/** Onde o Codex deixa a cópia dele de cada imagem gerada. */
export function generatedImagesDir(codexHome: string, threadId: string): string {
  return `${codexHome.replace(/\/+$/, '')}/generated_images/${threadId}`
}
