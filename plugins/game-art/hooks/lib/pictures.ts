// O que o painel mostra de cada variação, feito do PNG do run: um SVG em destaque, um de miniatura e os pixels do terminal.

import { joinPath } from './engine'
import type { GalleryEntry } from './gallery'
import { answerOf, scriptArgv } from './host'
import type { Host } from './host'
import { PIXELS_SIDE, SVG_SOURCE_LIMIT } from './raster'
import { finalFile, movingFile, panelFile, pixelsFile, singlePictureFile, tileFile } from './workdir'
import type { Variant } from './workdir'

const PANEL_SCRIPT = 'scripts/panel_images.py'
const TIMEOUT_MS = 120000
/** Imagens por chamada do script, para a linha de comando não crescer com o projeto. */
const BATCH = 25

/** O SVG de destaque de uma variação; é também a chave do erro dela. */
export const panelPath = (runDir: string, variant: Variant) => joinPath(runDir, panelFile(variant))

type Work = { panel: string; tile: string; pixels: string; sources: string[] }

/** As variações com preview e ainda sem as imagens do painel (runs novos e os de versões anteriores). */
async function missingPictures(host: Host, gallery: readonly GalleryEntry[]): Promise<Work[]> {
  const work = gallery.flatMap(entry =>
    [...new Set([...entry.choices, ...entry.saved.map(saved => saved.variant)])].map(variant => ({
      panel: panelPath(entry.runDir, variant),
      tile: joinPath(entry.runDir, tileFile(variant)),
      pixels: joinPath(entry.runDir, pixelsFile(variant)),
      // De uma animação o painel mostra o movimento, e não a folha.
      sources: entry.frames
        ? [movingFile(variant), singlePictureFile(variant, true)].map(file => joinPath(entry.runDir, file))
        : [
            joinPath(entry.runDir, singlePictureFile(variant, false)),
            joinPath(entry.runDir, finalFile(variant)),
            ...entry.saved.filter(saved => saved.variant === variant).map(saved => saved.path),
          ],
    })),
  )
  const isMissing = await Promise.all(
    work.map(async ({ panel, tile, pixels, sources }) => {
      const made = await Promise.all([panel, tile, pixels].map(path => host.exists(path)))
      return made.includes(false) && (await host.exists(sources[0] as string))
    }),
  )
  return work.filter((_, index) => isMissing[index])
}

/** O motivo de cada imagem que não deu para fazer, pelo caminho do SVG de destaque dela. */
export type PictureErrors = Record<string, string>

function failedIn(stdout: string): PictureErrors {
  return (answerOf(stdout) as { failed?: PictureErrors } | undefined)?.failed ?? {}
}

/** Faz as imagens que faltam, chamando `onBatch` a cada leva pronta; devolve as que não saíram. Lança quando o script não roda. */
export async function makePanelImages(host: Host, pluginRoot: string, gallery: readonly GalleryEntry[], onBatch: () => Promise<unknown>): Promise<PictureErrors> {
  const errors: PictureErrors = {}
  const missing = await missingPictures(host, gallery)
  for (let start = 0; start < missing.length; start += BATCH) {
    const pictures = missing.slice(start, start + BATCH).flatMap(({ panel, tile, pixels, sources }) => ['--picture', panel, tile, pixels, ...sources])
    const run = await host.run(scriptArgv(pluginRoot, PANEL_SCRIPT, ['--max-chars', String(SVG_SOURCE_LIMIT), '--pixels-side', String(PIXELS_SIDE), ...pictures]), {
      timeoutMs: TIMEOUT_MS,
    })
    if (run.exitCode !== 0) throw new Error(run.stderr.trim() || `panel images exited with ${run.exitCode}`)
    Object.assign(errors, failedIn(run.stdout))
    await onBatch()
  }
  return errors
}
