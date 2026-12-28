// A pasta de trabalho na raiz do projeto: guia de estilo (versionado) e os runs de geração (fora do git e da engine).

import { joinPath } from './engine'
import type { Host } from './host'
import { KIND_SPECS } from './kinds'

export const WORKDIR = '.game-art'
export const RUNS_DIR = 'runs'
export const STYLE_FILE = 'style.json'
/** O registro do run e o prompt enviado. */
export const RUN_FILE = 'run.json'
/** O que do run foi gravado no projeto (a galeria lê). */
export const SAVED_FILE = 'saved.json'
export const PROMPT_FILE = 'prompt.txt'

/** As variações de um run; uma geração simples é a variação `a`. */
export const VARIANTS = ['a', 'b', 'c'] as const
export type Variant = (typeof VARIANTS)[number]

export function isVariant(value: unknown): value is Variant {
  return typeof value === 'string' && (VARIANTS as readonly string[]).includes(value)
}

/** Por variação: o bruto do Codex, os eventos dele, a miniatura que o modelo vê e, com várias, a versão processada. */
export const rawFile = (variant: Variant, isAnimated = false) => `raw-${variant}.${isAnimated ? 'gif' : 'png'}`
/** De uma animação: os quadros em grade, a versão que o Codex redesenhou dela, e os quadros prontos em movimento. */
export const motionFile = (variant: Variant) => `motion-${variant}.png`
export const redrawnFile = (variant: Variant) => `redrawn-${variant}.png`
/** Por que o redesenho não saiu: com ele, valem os quadros do GIF. */
export const redrawErrorFile = (variant: Variant) => `redraw-error-${variant}.txt`
export const redrawEventsFile = (variant: Variant) => `codex-redraw-${variant}.jsonl`
/** O primeiro quadro pronto, no tamanho real. */
export const stillFile = (variant: Variant) => `still-${variant}.png`
/** A imagem de uma variação num quadro só: o preview de uma animação é a grade de todos. */
export const singlePictureFile = (variant: Variant, isAnimated: boolean) => (isAnimated ? stillFile(variant) : previewFile(variant))
export const movingFile = (variant: Variant) => `moving-${variant}.webp`
export const eventsFile = (variant: Variant) => `codex-${variant}.jsonl`
export const previewFile = (variant: Variant) => `preview-${variant}.png`
export const finalFile = (variant: Variant) => `final-${variant}.png`
/** Os pixels que o painel desenha em células, no terminal. */
export const pixelsFile = (variant: Variant) => `pixels-${variant}.json`

/** O que o painel mostra fora do terminal: a imagem em destaque e a miniatura da grade. */
export const panelFile = (variant: Variant) => `panel-${variant}.svg`
export const tileFile = (variant: Variant) => `cover-${variant}.svg`

/** O .gitignore que as versões até a 0.3.0 criavam: ainda intocado, é trocado pelo atual. */
const OLD_GITIGNORE = `${RUNS_DIR}/\n`

/**
 * Criados uma vez, e nunca sobrescritos se alguém os editou: o git ignora os runs e os concepts gravados na pasta; o
 * Godot não importa nada dela.
 */
const MARKERS: Record<string, string> = {
  '.gitignore': `${RUNS_DIR}/\n${KIND_SPECS.concept.folder}/\n`,
  '.gdignore': '',
}

export function workdirOf(projectRoot: string): string {
  return joinPath(projectRoot, WORKDIR)
}

export async function ensureWorkdir(host: Host, projectRoot: string): Promise<void> {
  const dir = workdirOf(projectRoot)
  for (const [file, text] of Object.entries(MARKERS)) {
    const path = joinPath(dir, file)
    const isOutdated = file === '.gitignore' && (await host.readText(path)) === OLD_GITIGNORE
    if (isOutdated || !(await host.exists(path))) await host.writeText(path, text)
  }
}

function stamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** `.game-art/runs/<name>/<YYYYMMDD-HHMMSS>`, com sufixo quando dois runs caem no mesmo segundo. */
export async function newRunDir(host: Host, projectRoot: string, name: string, now: Date): Promise<string> {
  const parent = joinPath(workdirOf(projectRoot), RUNS_DIR, name)
  const taken = new Set(await host.list(parent))
  const base = stamp(now)
  for (let index = 1; ; index++) {
    const id = index === 1 ? base : `${base}-${index}`
    if (!taken.has(id)) return joinPath(parent, id)
  }
}
