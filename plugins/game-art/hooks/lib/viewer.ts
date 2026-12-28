// O "view" do painel no terminal: as imagens de verdade (sixel ou kitty), numa divisão da janela ao lado do Claude
// Code quando o terminal deixa abrir uma, ou por cima dele até uma tecla. O mod e o visualizador trocam arquivos numa
// pasta só deles: o cabeçalho do view_images.py descreve cada um, e os nomes vão daqui para ele por argumento.

import type { GameArtViewer } from '../../types'
import { joinPath } from './engine'
import type { GalleryEntry } from './gallery'
import { messageOf, scriptArgv } from './host'
import type { Host } from './host'
import { finalFile, isVariant, previewFile } from './workdir'
import type { Variant } from './workdir'

const VIEW_SCRIPT = 'scripts/view_images.py'
/** Quanto esperar o visualizador abrir: na primeira vez o uv ainda baixa as bibliotecas dele. */
const START_MS = 90000
/** Fatia da janela que o visualizador ocupa. */
const SPLIT_SIZE = '0.45'

/** Os arquivos da pasta de troca. */
export const VIEWER_FILES = { show: 'show.json', open: 'open', pick: 'pick.json' } as const
const FILE_ARGS = Object.entries(VIEWER_FILES).flatMap(([role, name]) => [`--${role}`, name])

export type Viewer = GameArtViewer
export type Pick = { runDir: string; variant: Variant }

/** O show.json: as variações a mostrar; o script usa a maior fonte legível de cada uma. */
export function showOf(entry: GalleryEntry, variants: readonly Variant[]): string {
  const images = variants.map(variant => {
    const chosen = entry.saved.find(saved => saved.variant === variant)
    return {
      variant,
      label: `${chosen ? 'chosen' : 'option'} ${variant}`,
      isChosen: chosen !== undefined,
      sources: [...(chosen ? [chosen.path] : []), ...[finalFile(variant), previewFile(variant)].map(file => joinPath(entry.runDir, file))],
    }
  })
  return JSON.stringify({ title: entry.name, runDir: entry.runDir, images })
}

/** Por cima do Claude Code, que pausa até uma tecla. Devolve um aviso quando não deu, nunca lança. */
export async function viewOver(host: Host, pluginRoot: string, dir: string, show: string): Promise<string | undefined> {
  try {
    await host.writeText(joinPath(dir, VIEWER_FILES.show), show)
    const { exitCode } = await host.run(scriptArgv(pluginRoot, VIEW_SCRIPT, [dir, ...FILE_ARGS, '--once']), { terminal: true })
    // Com o terminal entregue, o engine não captura a saída: só o código de saída conta o que houve.
    return exitCode === 0 ? undefined : `could not show the images in the terminal (exit ${exitCode}): use open`
  } catch (error) {
    return `could not show the images in the terminal: ${messageOf(error)}`
  }
}

/** Numa divisão do Windows Terminal ao lado; devolve se ela abriu. */
export async function openBeside(host: Host, pluginRoot: string, distro: string, dir: string, show: string): Promise<boolean> {
  try {
    await host.writeText(joinPath(dir, VIEWER_FILES.show), show)
    // O wsl.exe não passa pelo shell de login, então o uv vai pelo caminho; o pai deste sh é o Claude Code, e o
    // visualizador se fecha quando ele acabar.
    const [uv = '', owner = ''] = (await host.run(['sh', '-c', 'command -v uv && echo $PPID'])).stdout.trim().split('\n')
    if (!uv.startsWith('/') || !/^\d+$/.test(owner)) return false
    const viewer = scriptArgv(pluginRoot, VIEW_SCRIPT, [dir, ...FILE_ARGS, '--owner', owner], uv)
    const opened = await host.run(['wt.exe', '-w', '0', 'split-pane', '-V', '--size', SPLIT_SIZE, '--title', 'game-art', 'wsl.exe', '-d', distro, '--exec', ...viewer])
    return opened.exitCode === 0
  } catch {
    return false
  }
}

export type Sync = { viewer: Viewer | null; pick?: Pick; warning?: string }

function parsePick(text: string | undefined, after: number): (Pick & { seq: number }) | undefined {
  if (text === undefined) return undefined
  try {
    const { seq, runDir, variant } = JSON.parse(text) as Record<string, unknown>
    return typeof seq === 'number' && seq > after && typeof runDir === 'string' && isVariant(variant) ? { seq, runDir, variant } : undefined
  } catch {
    return undefined
  }
}

/** Uma volta da conversa com o visualizador ao lado: entrega o que o painel mostra e recolhe a escolha da pessoa. */
export async function syncViewer(host: Host, viewer: Viewer, show: string | undefined, now: number): Promise<Sync> {
  const pid = await host.readText(joinPath(viewer.dir, VIEWER_FILES.open))
  if (pid === undefined) {
    // Ele apaga a pasta ao sair.
    if (viewer.isUp) return { viewer: null }
    return now - viewer.startedAt > START_MS ? { viewer: null, warning: 'the image viewer did not open: use open' } : { viewer }
  }
  if (!(await host.exists(`/proc/${pid.trim()}`))) return { viewer: null }
  const next: Viewer = { ...viewer, isUp: true }
  if (show !== undefined && show !== viewer.sent) {
    await host.writeText(joinPath(viewer.dir, VIEWER_FILES.show), show)
    next.sent = show
  }
  const pick = parsePick(await host.readText(joinPath(viewer.dir, VIEWER_FILES.pick)), viewer.seq)
  if (pick === undefined) return { viewer: next }
  return { viewer: { ...next, seq: pick.seq }, pick: { runDir: pick.runDir, variant: pick.variant } }
}
