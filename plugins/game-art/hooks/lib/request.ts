// A tool de geração que o Claude chama: identidade, schema, validação da entrada e a resolução contra o guia de estilo.

import { absolute } from './engine'
import { KIND_SPECS, KINDS } from './kinds'
import type { Kind } from './kinds'
import { VARIANTS } from './workdir'

export const PLUGIN_NAME = 'game-art'

/** O nome completo com que o engine lista uma tool deste plugin. */
export function toolId<Name extends string>(name: Name): `mcp__${typeof PLUGIN_NAME}__${Name}` {
  return `mcp__${PLUGIN_NAME}__${name}`
}

export const TOOL_NAME = 'generate_asset'
export const TOOL_ID = toolId(TOOL_NAME)

/** Quantas imagens de referência a ferramenta de imagem do Codex aceita por chamada (MAX_EDIT_IMAGES, no Codex). */
export const MAX_REFERENCES = 5

/** Os limites do GIF na ferramenta de imagem do Codex (GifOptions, no Codex) e o padrão do plugin. */
export const ANIMATION_FRAMES = { min: 2, max: 16, default: 8 } as const
export const ANIMATION_FRAME_MS = { min: 20, max: 2000, default: 120 } as const

/** Lado máximo pedido para o asset final. */
export const MAX_SIDE = 4096
export const MAX_VARIANTS = VARIANTS.length

export const TOOL_DESCRIPTION = [
  'Generate one game art asset with the Codex CLI image generator and save it as a PNG in the game project (Godot, Unity or Unreal, detected from the session directory).',
  'Kinds: sprite, icon, ui (transparent by default, trimmed); texture (seamless, power-of-two); background; concept.',
  'pixelArt keys out a flat magenta background and scales with nearest neighbour; otherwise transparency comes from the generator.',
  'The project style guide (.game-art/style.json, see init_style) fills style, pixelArt, references and the size per kind; fields given here win.',
  'animation makes a looping animation instead of a still image (idle, walk, attack): the saved PNG is a sprite sheet with equal cells, and size is the size of each frame. Describe one simple movement in prompt, and always pass the finished still art of the subject in references, in its highest quality: it is the target every frame must match. When there is none yet, generate the still asset first. animation.refine requires it.',
  'Pass references (image paths) to keep a character or style consistent. One call takes 30 to 120 seconds.',
  'Returns the saved path, its size, any quality warnings, a preview image to check the result, and what to do in the engine.',
].join(' ')

export const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    prompt: { type: 'string', description: 'What to draw: subject, pose, mood, colours.' },
    name: { type: 'string', description: 'File name without extension (letters, digits, - and _), e.g. "player_idle".' },
    kind: { type: 'string', enum: [...KINDS] },
    style: { type: 'string', description: 'Art direction, e.g. "16-bit pixel art, 1px dark outline". Default: the style guide\'s.' },
    pixelArt: { type: 'boolean', description: 'Crisp pixel art: magenta chroma key and nearest-neighbour scaling. Default: the style guide\'s, else false.' },
    transparent: { type: 'boolean', description: 'Override the kind\'s default background.' },
    animation: {
      type: 'object',
      description: 'Generate a looping animation and save it as a sprite sheet. {} uses the defaults. Not for textures.',
      properties: {
        frames: { type: 'integer', minimum: ANIMATION_FRAMES.min, maximum: ANIMATION_FRAMES.max, description: `Number of frames. Default ${ANIMATION_FRAMES.default}.` },
        frameMs: { type: 'integer', minimum: ANIMATION_FRAME_MS.min, maximum: ANIMATION_FRAME_MS.max, description: `Duration of each frame in milliseconds. Default ${ANIMATION_FRAME_MS.default}.` },
        refine: { type: 'boolean', description: `Redraw all frames in full quality from the first pass: full colour and smooth edges instead of the 256 colours and hard edges of a GIF. Needs the still art of the subject in references (up to ${MAX_REFERENCES - 1}), which goes to Codex together with the strip of frames. Costs one more generation and twice the time. Ignored for pixel art. Default false.` }
      },
      additionalProperties: false,
    },
    references: { type: 'array', items: { type: 'string' }, maxItems: MAX_REFERENCES, description: 'Image paths the result must match (character, style). Replaces the style guide\'s.' },
    width: { type: 'integer', minimum: 1, maximum: MAX_SIDE, description: 'Final width in pixels; give height too. Default: the style guide\'s size for the kind.' },
    height: { type: 'integer', minimum: 1, maximum: MAX_SIDE, description: 'Final height in pixels; give width too.' },
    dest: { type: 'string', description: 'Folder to save into, relative to the project root; default is the engine\'s art folder for the kind.' },
    open: { type: 'boolean', description: 'Also open the saved PNG for the user (VS Code tab, or the Windows/Linux image viewer).' },
    background: {
      type: 'boolean',
      description: 'Return at once and keep generating in the background; the result arrives later as a message. Use for batches, not when the asset is needed right away.',
    },
    variants: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_VARIANTS,
      description: `Generate up to ${MAX_VARIANTS} versions to choose from (two at a time). With more than one, nothing is saved into the project until keep_variant.`,
    },
  },
  required: ['prompt', 'name', 'kind'],
  additionalProperties: false,
} as const

export type Size = { width: number; height: number }

/** Uma animação pedida: quantos quadros, quanto dura cada um em ms, e se o Codex os redesenha em qualidade cheia. */
export type Animation = { frames: number; frameMs: number; refine: boolean }

/** O que veio na chamada, só o que foi dito: o que faltar o guia de estilo ou o tipo completam. */
export type AssetInput = {
  prompt: string
  name: string
  kind: Kind
  style?: string
  pixelArt?: boolean
  transparent?: boolean
  animation?: Animation
  references?: string[]
  size?: Size
  dest?: string
  open: boolean
  variants: number
  background: boolean
}

/** O pedido resolvido: referências absolutas, nada em aberto. */
export type AssetRequest = {
  prompt: string
  name: string
  kind: Kind
  style?: string
  pixelArt: boolean
  transparent: boolean
  /** Ausente numa imagem parada. */
  animation?: Animation
  references: string[]
  size?: Size
  dest?: string
  open: boolean
}

/** O guia de estilo do projeto (.game-art/style.json). */
export type StyleGuide = {
  style?: string
  pixelArt?: boolean
  /** Relativas à raiz do projeto. */
  references?: string[]
  sizes?: Partial<Record<Kind, Size>>
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/

export function isKind(value: unknown): value is Kind {
  return typeof value === 'string' && (KINDS as readonly string[]).includes(value)
}

export function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`${field} must be a string`)
  return value.trim() === '' ? undefined : value.trim()
}

export function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new Error(`${field} must be a boolean`)
  return value
}

export function optionalPaths(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(path => typeof path !== 'string' || path.trim() === '')) {
    throw new Error(`${field} must be a list of image paths`)
  }
  if (value.length > MAX_REFERENCES) throw new Error(`${field} takes at most ${MAX_REFERENCES} images: the Codex image tool refuses more`)
  return value.map(path => (path as string).trim())
}

function integerIn(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error(`${field} must be an integer from ${min} to ${max}`)
  return value
}

export function side(value: unknown, field: string): number | undefined {
  return value === undefined ? undefined : integerIn(value, field, 1, MAX_SIDE)
}

function optionalAnimation(value: unknown, kind: Kind): Animation | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('animation must be an object, like { "frames": 8, "frameMs": 120 }')
  if (KIND_SPECS[kind].seamless) throw new Error(`animation does not work with kind ${kind}`)
  const { frames = ANIMATION_FRAMES.default, frameMs = ANIMATION_FRAME_MS.default, refine } = value as Record<string, unknown>
  return {
    frames: integerIn(frames, 'animation.frames', ANIMATION_FRAMES.min, ANIMATION_FRAMES.max),
    frameMs: integerIn(frameMs, 'animation.frameMs', ANIMATION_FRAME_MS.min, ANIMATION_FRAME_MS.max),
    refine: optionalBoolean(refine, 'animation.refine') === true,
  }
}

/** Valida a entrada da tool. Lança Error com a mensagem para o modelo. */
export function parseInput(input: Record<string, unknown>): AssetInput {
  const prompt = optionalString(input.prompt, 'prompt')
  if (prompt === undefined) throw new Error('prompt is required')
  const name = optionalString(input.name, 'name')
  if (name === undefined || !NAME_PATTERN.test(name)) {
    throw new Error('name is required: letters, digits, - and _, starting with a letter or digit, up to 100 characters')
  }
  if (!isKind(input.kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}`)
  const width = side(input.width, 'width')
  const height = side(input.height, 'height')
  if ((width === undefined) !== (height === undefined)) throw new Error('give both width and height, or neither')
  const variants = integerIn(input.variants ?? 1, 'variants', 1, MAX_VARIANTS)

  return {
    prompt,
    name,
    kind: input.kind,
    style: optionalString(input.style, 'style'),
    pixelArt: optionalBoolean(input.pixelArt, 'pixelArt'),
    transparent: optionalBoolean(input.transparent, 'transparent'),
    animation: optionalAnimation(input.animation, input.kind),
    references: optionalPaths(input.references, 'references'),
    size: width !== undefined && height !== undefined ? { width, height } : undefined,
    dest: optionalString(input.dest, 'dest'),
    open: optionalBoolean(input.open, 'open') === true,
    variants,
    background: optionalBoolean(input.background, 'background') === true,
  }
}

/**
 * Campo a campo, a chamada vence o guia e o guia vence o padrão do tipo. Referências da chamada
 * são relativas à sessão; as do guia, à raiz do projeto. Lança Error com a mensagem para o modelo.
 */
export function resolveRequest(input: AssetInput, guide: StyleGuide | undefined, cwd: string, projectRoot: string): AssetRequest {
  const references = input.references
    ? input.references.map(path => absolute(cwd, path))
    : (guide?.references ?? []).map(path => absolute(projectRoot, path))
  const pixelArt = input.pixelArt ?? guide?.pixelArt ?? false
  // Redesenhar tiraria a pixel art da grade dela.
  const animation = input.animation && { ...input.animation, refine: input.animation.refine && !pixelArt }
  if (animation?.refine) {
    // As do guia não bastam: elas dizem o estilo, e o redesenho precisa do modelo do personagem.
    if (!input.references?.length) {
      throw new Error('animation.refine needs references: pass the finished still art of the subject, in its highest quality, so the redrawn frames match it. If there is none yet, generate the still asset first')
    }
    if (input.references.length >= MAX_REFERENCES) throw new Error(`animation.refine takes at most ${MAX_REFERENCES - 1} references: the strip of frames is one of the ${MAX_REFERENCES} images`)
  }
  return {
    prompt: input.prompt,
    name: input.name,
    kind: input.kind,
    style: input.style ?? guide?.style,
    pixelArt,
    transparent: input.transparent ?? KIND_SPECS[input.kind].transparent,
    animation,
    references,
    size: input.size ?? guide?.sizes?.[input.kind],
    dest: input.dest,
    open: input.open,
  }
}
