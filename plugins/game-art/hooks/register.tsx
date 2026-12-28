// Fiação dos eventos para a lib. Só este arquivo toca no `$`.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookFailure, Register, RenderInput, RenderSurface } from 'claude-code'

import { generateAsset, keepVariant, outcomeText } from './lib/asset'
import type { AssetOutcome, AssetSettings } from './lib/asset'
import { findProject } from './lib/engine'
import { isPending, scanGallery, unchoose, whenOf } from './lib/gallery'
import { ALL_KINDS, cell, fileName, inlineText, isSelected, kindsIn, optionsOf, PLACED_TEXT, relativeTo, savedByKind, summaryOf, tileName, tilesOf, viewOf } from './lib/panel'
import type { GalleryEntry } from './lib/gallery'
import { messageOf } from './lib/host'
import type { Host } from './lib/host'
import { KIND_SPECS } from './lib/kinds'
import { KEEP_DESCRIPTION, KEEP_ID, KEEP_NAME, KEEP_SCHEMA, parseKeep } from './lib/keep'
import type { KeepInput } from './lib/keep'
import type { GameArtGalleryEntry, GameArtJobs, GameArtSelection, GameArtViewer } from '../types'
import { openersFor, openImage, outcomeBlocks } from './lib/preview'
import type { Opener } from './lib/preview'
import { makePanelImages, panelPath } from './lib/pictures'
import { openBeside, showOf, syncViewer, viewOver } from './lib/viewer'
import type { AssetInput } from './lib/request'
import { cellSizeOf, parsePixels, rasterOf } from './lib/raster'
import type { Pixels } from './lib/raster'
import { finalFile, panelFile, pixelsFile, rawFile, RUN_FILE, singlePictureFile, tileFile } from './lib/workdir'
import type { Variant } from './lib/workdir'
import { INPUT_SCHEMA, parseInput, PLUGIN_NAME, TOOL_DESCRIPTION, TOOL_ID, TOOL_NAME } from './lib/request'
import { INIT_STYLE_DESCRIPTION, INIT_STYLE_ID, INIT_STYLE_NAME, INIT_STYLE_SCHEMA, initStyle } from './lib/style'

const DEFAULT_TIMEOUT_MS = 300000

const jobsAtom = atom({ plugin: 'game-art', key: 'jobs' } as const, [] as GameArtJobs)
const rootAtom = atom({ plugin: 'game-art', key: 'root' } as const, '')
const galleryAtom = atom({ plugin: 'game-art', key: 'gallery' } as const, [] as GameArtGalleryEntry[])
const confirmingAtom = atom({ plugin: 'game-art', key: 'confirming' } as const, null as string | null)
const selectedAtom = atom({ plugin: 'game-art', key: 'selected' } as const, null as GameArtSelection | null)
const inlineAtom = atom({ plugin: 'game-art', key: 'inline' } as const, '')
const inlineRepliesAtom = atom({ plugin: 'game-art', key: 'inlineReplies' } as const, 0)

const picturesAtom = atom({ plugin: 'game-art', key: 'pictures' } as const, 0)
const pictureErrorsAtom = atom({ plugin: 'game-art', key: 'pictureErrors' } as const, {} as Record<string, string>)
const filterAtom = atom({ plugin: 'game-art', key: 'filter' } as const, ALL_KINDS as string)
const viewerAtom = atom({ plugin: 'game-art', key: 'viewer' } as const, null as GameArtViewer | null)
const isExpandedAtom = atom({ plugin: 'game-art', key: 'isExpanded' } as const, false)

const COMMAND = 'game-art'
/** Largura da galeria na conversa quando a superfície não informa a dela. */
const INLINE_COLUMNS = 100
const PANE = 'game-art-gallery'
const PANE_TITLE = 'game-art'
/** Quantos assets gravados o painel lista (os mais novos). */
const PANE_SAVED_LIMIT = 40
/**
 * A partir desta largura o painel põe lista e detalhe lado a lado; abaixo, empilha, para a imagem usar a largura toda:
 * no terminal, coluna é resolução.
 */
const WIDE_COLUMNS = 140
/**
 * A imagem no terminal usa a altura do painel menos o que o cabeçalho, os textos e os botões ocupam: com a letra do
 * terminal menor cabem mais células, e a imagem ganha detalhe.
 */
const PICTURE_CHROME_ROWS = 13
const PICTURE_MIN_ROWS = 10
/** Altura do painel quando a superfície não informa a dela. */
const DEFAULT_ROWS = 37
/** De quanto em quanto tempo o mod fala com o visualizador ao lado. */
const VIEWER_POLL_MS = 400
const LIST_MAX_COLUMNS = 52
const NAME_MAX_COLUMNS = 24
/** Largura de cada miniatura da grade, e quantas aparecem antes do "show all". */
const TILE_COLUMNS = 24
const TILE_NAME_COLUMNS = 22
const TILE_LIMIT = 12

function hostOf($: EngineInterface): Host {
  return {
    run: (argv, options) => $.process.run(argv, options),
    exists: path => $.fs.exists(path),
    writeText: (path, text) => $.fs.write(path, text),
    readText: async path => {
      try {
        return await $.fs.read(path)
      } catch {
        return undefined
      }
    },
    readBase64: async path => {
      try {
        return (await $.fs.read(path, { as: 'bytes' })).base64
      } catch {
        return undefined
      }
    },
    list: async dir => {
      try {
        return (await $.fs.list(dir)).map(entry => entry.name)
      } catch {
        return []
      }
    },
  }
}

/** Onde o Codex guarda o estado dele: `CODEX_HOME`, ou `~/.codex`. */
async function codexHomeOf($: EngineInterface): Promise<string> {
  const configured = await $.env.get('CODEX_HOME')
  if (configured) return configured
  const home = await $.env.get('HOME')
  return home ? `${home}/.codex` : ''
}

/** `surface`: a de quem desenhou o clique; sem ela (uma tool), só o ambiente diz. */
async function openersOf($: EngineInterface, surface?: RenderSurface): Promise<Opener[]> {
  const procVersion = await $.fs.read('/proc/version').catch(() => undefined)
  return openersFor(surface, await $.env.get('TERM_PROGRAM'), procVersion)
}

type Configured = Pick<AssetSettings, 'codexModel' | 'generationTimeoutMs'>

async function settingsOf($: EngineInterface, configured: Configured): Promise<AssetSettings> {
  return { ...configured, pluginRoot: $.plugin.root, cwd: await $.session.cwd(), codexHome: await codexHomeOf($), now: () => new Date() }
}

/** Relê os runs do projeto para o painel; a escrita no estado redesenha quem lê. */
async function refreshGallery($: EngineInterface): Promise<void> {
  const host = hostOf($)
  const root = (await findProject(host, await $.session.cwd())).root
  await update($, rootAtom, () => root)
  const entries = await scanGallery(host, root)
  await update($, galleryAtom, () => entries)
  void drawPictures($, entries)
}

/** A galeria que espera as imagens dela, e se já há uma passada fazendo as de outra. */
let queued: GameArtGalleryEntry[] | undefined
let isDrawing = false

/** Faz em segundo plano o que o painel mostra de cada imagem; até lá ele diz que está preparando. Uma passada por vez. */
async function drawPictures($: EngineInterface, entries: GameArtGalleryEntry[]): Promise<void> {
  queued = entries
  if (isDrawing) return
  isDrawing = true
  try {
    while (queued) {
      const next: GameArtGalleryEntry[] = queued
      queued = undefined
      await drawGallery($, next)
    }
  } catch (error) {
    // Num reload o `$` já recusa tudo, inclusive o toast: não há a quem avisar.
    try {
      $.ui.toast(`game-art: could not prepare the panel images (${messageOf(error)})`)
    } catch {}
  } finally {
    isDrawing = false
  }
}

async function drawGallery($: EngineInterface, entries: GameArtGalleryEntry[]): Promise<void> {
  // A cada leva pronta, e não só no fim: as mais novas aparecem primeiro.
  const errors = await makePanelImages(hostOf($), $.plugin.root, entries, () => update($, picturesAtom, count => count + 1))
  const known = await read($, pictureErrorsAtom)
  await update($, pictureErrorsAtom, () => errors)
  // Cada refresh tenta de novo; só uma falha nova avisa.
  const fresh = Object.entries(errors).filter(([panel]) => !(panel in known))
  if (fresh[0]) $.ui.toast(`game-art: could not draw ${fresh.length === 1 ? 'a preview' : `${fresh.length} previews`} (${fresh[0][1]})`)
}

/**
 * Mostra o painel depois de uma geração ou gravação, quando há imagem nova para conferir; nunca só porque a sessão
 * começou. Aberto sem o usuário pedir, o engine só o encaixa como barra
 * lateral num terminal largo; num estreito ele espera, e o /game-art abre na hora.
 */
function showPane($: EngineInterface): void {
  void $.ui.open({ id: PANE, title: PANE_TITLE }).catch(() => undefined)
}

/**
 * Sem true color o Claude Code reduz cada cor à mais próxima de 256, e marrons e tons de pele não existem lá. Testado:
 * nem a cor mais próxima por percepção nem dithering salvam pixel art de 32 px, então o painel só avisa.
 */
async function isTrueColor($: EngineInterface): Promise<boolean> {
  const colorterm = (await $.env.get('COLORTERM'))?.toLowerCase()
  return colorterm === 'truecolor' || colorterm === '24bit'
}

/** Como a superfície mostra imagem: SVG (VS Code, desktop, celular), PNG (kitty, Ghostty) ou células coloridas. */
type PictureMode = 'svg' | 'png' | 'cells'
/** O que o painel desenha de uma variação; `isGone` quando o run saiu do disco. */
type Picture = { pixels?: Pixels; png?: string; svg?: string; isGone?: true; error?: string }

/**
 * O `Image` mostra o PNG de verdade só onde o terminal fala o protocolo gráfico do kitty (kitty, Ghostty); nos outros
 * desenha apenas o texto alternativo, então o painel só o usa quando reconhece um desses e fica no Raster no resto.
 */
async function hasKittyGraphics($: EngineInterface): Promise<boolean> {
  if (await $.env.get('KITTY_WINDOW_ID')) return true
  if ((await $.env.get('TERM')) === 'xterm-kitty') return true
  return (await $.env.get('TERM_PROGRAM'))?.toLowerCase() === 'ghostty'
}

async function loadPicture($: EngineInterface, { runDir, frames }: GalleryEntry, variant: Variant, mode: PictureMode, svgFile = panelFile): Promise<Picture> {
  const host = hostOf($)
  if (mode === 'svg') {
    const svg = await host.readText(`${runDir}/${svgFile(variant)}`)
    if (svg !== undefined) return { svg }
  }
  const pixels = parsePixels(await host.readText(`${runDir}/${pixelsFile(variant)}`))
  if (pixels === undefined) {
    if (!(await host.exists(`${runDir}/${RUN_FILE}`))) return { isGone: true }
    const error = (await read($, pictureErrorsAtom))[panelPath(runDir, variant)]
    return error === undefined ? {} : { error }
  }
  return mode === 'png' ? { pixels, png: await host.readBase64(`${runDir}/${singlePictureFile(variant, frames !== undefined)}`) } : { pixels }
}

/** Clique no painel: abre a imagem no visualizador (aba do VS Code, Windows pelo WSL, ou xdg-open). */
async function openFromPane($: EngineInterface, surface: RenderSurface, path: string): Promise<void> {
  const host = hostOf($)
  if (!(await host.exists(path))) {
    $.ui.toast(`game-art: ${path} is not there any more: it was moved or deleted`)
    await refreshGallery($)
    return
  }
  const failed = await openImage(host, await openersOf($, surface), path)
  if (failed) $.ui.toast(`game-art: ${failed}`)
}

/** A distribuição do WSL quando dá para dividir a janela do Windows Terminal; undefined em qualquer outro terminal. */
async function splitDistro($: EngineInterface): Promise<string | undefined> {
  if (!(await $.env.get('WT_SESSION')) || (await $.env.get('TERM_PROGRAM')) === 'vscode') return undefined
  return $.env.get('WSL_DISTRO_NAME')
}

/** Clique em "view": as imagens de verdade ao lado do Claude Code, ou por cima dele onde a janela não se divide. */
async function viewFromPane($: EngineInterface, configured: Configured, entry: GalleryEntry, variants: readonly Variant[]): Promise<void> {
  const host = hostOf($)
  const now = await $.clock.now()
  // Em /tmp, e sem espaço no nome: o caminho atravessa a linha de comando do Windows.
  const dir = `/tmp/game-art-view-${now}-${Math.random().toString(36).slice(2, 8)}`
  const show = showOf(entry, variants)
  // Reservado antes de abrir: um segundo clique no meio do caminho não abre outro.
  const opening: GameArtViewer = { dir, sent: show, seq: 0, startedAt: now, isUp: false }
  if ((await update($, viewerAtom, current => current ?? opening))?.dir !== dir) return
  let isFollowed = false
  try {
    const distro = await splitDistro($)
    isFollowed = distro !== undefined && (await openBeside(host, $.plugin.root, distro, dir, show))
    if (isFollowed) {
      followViewer($, configured)
      return
    }
    const failed = await viewOver(host, $.plugin.root, dir, show)
    if (failed) $.ui.toast(`game-art: ${failed}`)
  } finally {
    if (!isFollowed) await update($, viewerAtom, () => null)
  }
}

/** Enquanto o visualizador está aberto: mostra nele o que o painel destaca e grava a opção escolhida nele. */
function followViewer($: EngineInterface, configured: Configured): void {
  let isBusy = false
  const timer = $.clock.every(VIEWER_POLL_MS, async () => {
    if (isBusy) return
    isBusy = true
    try {
      if (!(await syncOnce($, configured))) timer.cancel()
    } catch {
      // Um reload no meio da volta: o próximo carregamento retoma pelo estado.
    } finally {
      isBusy = false
    }
  })
}

/** Uma volta; devolve se o visualizador continua aberto. */
async function syncOnce($: EngineInterface, configured: Configured): Promise<boolean> {
  const viewer = await read($, viewerAtom)
  if (viewer === null) return false
  const gallery = await read($, galleryAtom)
  const { detail, shown } = viewOf(gallery, await read($, filterAtom), await read($, selectedAtom))
  const synced = await syncViewer(hostOf($), viewer, detail && showOf(detail.entry, shown), await $.clock.now())
  if (JSON.stringify(synced.viewer) !== JSON.stringify(viewer)) await update($, viewerAtom, () => synced.viewer)
  if (synced.warning) $.ui.toast(`game-art: ${synced.warning}`)
  const { pick } = synced
  const entry = pick && gallery.find(candidate => candidate.runDir === pick.runDir)
  // Uma tecla repetida antes de a tela mudar não grava a mesma opção duas vezes.
  if (pick && entry && !entry.saved.some(saved => saved.variant === pick.variant)) await keepFromPane($, configured, pick.runDir, pick.variant)
  return synced.viewer !== null
}

/** Clique em "gravar" no painel: o mesmo keep_variant que o Claude chama. */
async function keepFromPane($: EngineInterface, configured: Configured, runDir: string, variant: Variant): Promise<void> {
  const outcome = await keepVariant(hostOf($), await settingsOf($, configured), runDir, variant, undefined)
  if (!outcome.ok) {
    $.ui.toast(`game-art: ${outcome.error}`)
    return
  }
  await settle($, outcome, false)
  if (outcome.kind === 'asset') {
    const { path } = outcome.report
    await update($, selectedAtom, () => ({ runDir, path }))
  }
}

/** Segundo clique do "unchoose" no painel: tira o arquivo do projeto e a variação volta a ser opção. */
async function unchooseFromPane($: EngineInterface, runDir: string, path: string): Promise<void> {
  await update($, confirmingAtom, () => null)
  const outcome = await unchoose(hostOf($), runDir, path)
  $.ui.toast(outcome.ok ? `game-art: removed ${outcome.removed.join(', ') || path}` : `game-art: ${outcome.error}`)
  await refreshGallery($)
}

/** O que vem depois de uma geração que saiu: abre o PNG salvo se pedido, avisa e atualiza o painel. */
async function settle($: EngineInterface, outcome: AssetOutcome, open: boolean): Promise<void> {
  if (!outcome.ok) return
  await refreshGallery($)
  showPane($)
  if (outcome.kind === 'asset') {
    if (open) {
      const failed = await openImage(hostOf($), await openersOf($), outcome.report.animation?.gif ?? outcome.report.path)
      if (failed) outcome.report.warnings.push(failed)
    }
    $.ui.toast(`game-art: ${outcome.report.path}`)
  } else {
    $.ui.toast(`game-art: ${outcome.report.results.filter(result => result.ok).length} variants ready to choose`)
  }
}

/** A resposta de generate_asset e keep_variant: os blocos com o relatório e o preview. */
async function answer($: EngineInterface, outcome: AssetOutcome, open: boolean) {
  if (!outcome.ok) return { deny: `game-art: ${outcome.error}` }
  await settle($, outcome, open)
  return { result: await outcomeBlocks(hostOf($), outcome) }
}

function showJobs($: EngineInterface, jobs: GameArtJobs): void {
  $.ui.status(jobs.length > 0 ? `game-art: ${jobs.length} generating in the background (${jobs.join(', ')})` : undefined)
}

function withoutOne(jobs: GameArtJobs, name: string): GameArtJobs {
  const index = jobs.indexOf(name)
  return index < 0 ? jobs : [...jobs.slice(0, index), ...jobs.slice(index + 1)]
}

/**
 * Um reload do mod (ou do worker) descarta o ambiente que acompanhava os jobs, e o Codex deles morre junto. O `$.state`
 * fica: os nomes que sobraram ali no `session.start` são de jobs que não vão terminar, e a conversa precisa saber.
 */
async function reportInterruptedJobs($: EngineInterface): Promise<void> {
  const orphans = await read($, jobsAtom)
  if (orphans.length === 0) return
  showJobs($, await update($, jobsAtom, () => []))
  const names = orphans.map(name => `"${name}"`).join(', ')
  const text = `game-art background job${orphans.length === 1 ? '' : 's'} ${names} stopped before finishing (the mod reloaded); nothing was saved into the project. Run generate_asset again for ${orphans.length === 1 ? 'it' : 'them'}.`
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
  $.ui.toast(`game-art: ${orphans.length} background job${orphans.length === 1 ? '' : 's'} interrupted`)
}

/**
 * Uma geração que segue depois que a tool respondeu. Ao terminar, o resultado vira um prompt do plugin: um turno
 * próprio assim que a sessão estiver ociosa (depois do turno em andamento, se houver), para o Claude seguir com o
 * asset sem esperar o usuário. O usuário também recebe toast e notificação.
 */
async function runInBackground($: EngineInterface, settings: AssetSettings, request: AssetInput): Promise<void> {
  try {
    showJobs($, await update($, jobsAtom, jobs => [...jobs, request.name]))
    let text: string
    try {
      const outcome = await generateAsset(hostOf($), settings, request)
      await settle($, outcome, request.open)
      text = outcomeText(outcome)
    } catch (error) {
      text = `Failed internally: ${messageOf(error)}`
    }
    showJobs($, await update($, jobsAtom, jobs => withoutOne(jobs, request.name)))
    const headline = `game-art background job "${request.name}" finished`
    await $.ui.notify(headline, { title: 'game-art' })
    await $.prompt.submit({ text: `${headline}.\n${text}` })
  } catch {
    // O ambiente deste job acabou (reload, fim da sessão): o `$` recusa tudo. O nome que ficou no estado é
    // o aviso: o session.start do próximo carregamento o reporta como interrompido.
  }
}

/**
 * A galeria: o painel lateral a desenha e, onde a superfície não põe painéis (a extensão do VS Code), a resposta do
 * /game-art na conversa.
 */
async function galleryTree($: EngineInterface, e: RenderInput<'Pane' | 'CommandOutput'>, configured: Configured, available: number, availableRows = DEFAULT_ROWS) {
  const elements = $.ui.resolve(e)
  const { Box, Button, Progress, Select, Text } = elements
  // A superfície decide, não um `in` na tabela: a do terminal também responde por elementos que ele não desenha.
  const Svg = e.surface === 'terminal' ? undefined : $.ui.resolve(e as typeof e & { surface: 'vscode' }).Svg
  const root = await read($, rootAtom)
  const everything = await read($, galleryAtom)
  const jobs = await read($, jobsAtom)
  const filter = await read($, filterAtom)
  const { gallery, detail, shown } = viewOf(everything, filter, await read($, selectedAtom))
  const confirming = await read($, confirmingAtom)
  // Ler o contador inscreve este desenho: quando as imagens ficam prontas, ele se refaz.
  await read($, picturesAtom)

  const kittyGraphics = e.surface === 'terminal' && (await hasKittyGraphics($))
  const mode: PictureMode = e.surface !== 'terminal' ? 'svg' : kittyGraphics ? 'png' : 'cells'
  // Com a imagem de verdade ao lado, a miniatura em células só tomaria o espaço dos botões.
  const viewer = await read($, viewerAtom)
  const isBeside = e.surface === 'terminal' && viewer?.isUp === true
  const pictures = isBeside ? [] : await Promise.all(shown.map(variant => loadPicture($, detail!.entry, variant, mode)))

  // Uma imagem desenhada: SVG fora do terminal, Image no kitty/Ghostty, Raster nos outros terminais.
  const view = ({ pixels, png, svg, isGone, error }: Picture, columns: number, key: string, alt: string) => {
    if (isGone) return <Text dimColor>(the run files were moved or deleted: press refresh)</Text>
    if (error !== undefined) return <Text color="error">(could not draw the preview: {error}; use open)</Text>
    if (svg && Svg) return <Svg source={svg} alt={alt} />
    if (pixels === undefined || Svg) return <Text dimColor>(preparing the preview)</Text>
    const { Image, Raster } = $.ui.resolve(e as typeof e & { surface: 'terminal' })
    const maxRows = Math.max(PICTURE_MIN_ROWS, availableRows - PICTURE_CHROME_ROWS)
    if (png) {
      const size = cellSizeOf(pixels, columns, maxRows)
      return <Image key={key} source={{ png }} columns={size.columns} rows={size.rows} alt={alt} />
    }
    return <Raster key={key} {...rasterOf(pixels, columns, maxRows)} />
  }

  // Uma opção de um run: a imagem e, embaixo, "chosen" (com o arquivo e o unchoose) quando já está no projeto, ou
  // "save" quando não; open nas duas. O unchoose apaga um arquivo do projeto, então pede um segundo clique.
  const option = (entry: GalleryEntry, variant: Variant, picture: Picture, columns: number, width?: string) => {
    const chosen = entry.saved.find(item => item.variant === variant)
    const isConfirming = chosen !== undefined && confirming === chosen.path
    return (
      <Box key={`choice-${entry.runDir}-${variant}`} flexDirection="column" width={width}>
        {!isBeside && view(picture, columns, `picture-${entry.runDir}-${variant}`, `${entry.name} ${variant}`)}
        <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1}>
          {chosen ? (
            <Text>
              <Text bold color="success">{`chosen ${variant}`}</Text>
              <Text dimColor> · {fileName(chosen.path)}</Text>
            </Text>
          ) : (
            <Button key={`keep-${entry.runDir}-${variant}`} variant="primary" onPress={() => keepFromPane($, configured, entry.runDir, variant)}>
              {`save ${variant}`}
            </Button>
          )}
          <Button key={`view-${entry.runDir}-${variant}`} onPress={() => openFromPane($, e.surface, chosen?.path ?? `${entry.runDir}/${finalFile(variant)}`)}>
            open
          </Button>
          {entry.frames !== undefined && (
            <Button key={`play-${entry.runDir}-${variant}`} onPress={() => openFromPane($, e.surface, `${entry.runDir}/${rawFile(variant, true)}`)}>
              play
            </Button>
          )}
          {chosen && !isConfirming && (
            <Button key={`unchoose-${entry.runDir}-${variant}`} plain dimColor onPress={() => update($, confirmingAtom, () => chosen.path)}>
              unchoose
            </Button>
          )}
        </Box>
        {chosen && isConfirming && (
          <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1}>
            <Text color="error">{`delete ${fileName(chosen.path)}?`}</Text>
            <Button key={`confirm-${entry.runDir}-${variant}`} onPress={() => unchooseFromPane($, entry.runDir, chosen.path)}>
              confirm
            </Button>
            <Button key={`cancel-${entry.runDir}-${variant}`} plain onPress={() => update($, confirmingAtom, () => null)}>
              cancel
            </Button>
          </Box>
        )}
      </Box>
    )
  }

  const kinds = kindsIn(everything)
  const framesText = detail?.entry.frames ? ` · ${detail.entry.frames} frames` : ''
  const header = (
    <Box key="header" flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between" alignItems="center">
        <Text>
          <Text bold>{root === '' ? 'no project' : fileName(root)}</Text>
          <Text dimColor> · {summaryOf(everything)}</Text>
        </Text>
        <Box flexDirection="row" alignItems="center" columnGap={1}>
          {kinds.length > 1 && (
            <Select
              key="filter"
              value={gallery === everything ? ALL_KINDS : filter}
              options={[
                { value: ALL_KINDS, label: 'all kinds' },
                ...kinds.map(({ kind, count }) => ({ value: kind, label: `${KIND_SPECS[kind].folder} (${count})` })),
              ]}
              onSelect={picked => void update($, filterAtom, () => picked)}
            />
          )}
          <Button key="refresh" plain dimColor onPress={() => refreshGallery($)}>refresh</Button>
        </Box>
      </Box>
      {jobs.length > 0 && <Progress label={`generating ${jobs.join(', ')}`} />}
    </Box>
  )
  const detailText = detail && (
    <Box flexDirection="column">
      <Text bold size="heading" wrap="truncate-middle">{detail.kind === 'saved' ? fileName(detail.item.path) : detail.entry.name}</Text>
      <Text dimColor size="caption">
        {detail.kind === 'saved'
          ? `${detail.entry.kind}${framesText} · ${detail.item.width}x${detail.item.height} · ${whenOf(detail.entry.id)} · ${relativeTo(root, detail.item.path)}`
          : `${detail.entry.kind}${framesText} · ${whenOf(detail.entry.id)} · choose one to save into the project`}
      </Text>
    </Box>
  )
  const saveHint = detail?.kind === 'saved' && shown.length > 1 && (
    <Text dimColor size="caption">saving another option adds a file next to it; nothing is replaced</Text>
  )

  if (Svg) {
    const tiles = tilesOf(gallery)
    const visible = (await read($, isExpandedAtom)) ? tiles : tiles.slice(0, TILE_LIMIT)
    const covers = await Promise.all(visible.map(({ entry, item }) => loadPicture($, entry, item?.variant ?? entry.choices[0] ?? 'a', mode, tileFile)))
    // Lado a lado, as opções dividem a largura; a folga de 2% é o espaço entre elas.
    const optionWidth = shown.length > 1 ? `${Math.floor(100 / shown.length) - 2}%` : undefined
    return (
      <Box flexDirection="column" gap={1}>
        {header}
        {detail && (
          <Box key="detail" flexDirection="column" gap={1}>
            <Box flexDirection="row" flexWrap="wrap" alignItems="flex-end" columnGap={1} rowGap={1}>
              {shown.map((variant, slot) => option(detail.entry, variant, pictures[slot] ?? {}, 0, optionWidth))}
            </Box>
            {detailText}
            {saveHint}
          </Box>
        )}
        {tiles.length === 0 && <Text dimColor>Ask Claude for an asset; it shows up here.</Text>}
        {tiles.length > 1 && (
          <Box key="grid" flexDirection="row" flexWrap="wrap" gap={1}>
            {visible.map(({ entry, item }, slot) => {
              const isOn = isSelected(detail, entry, item)
              const name = tileName(item?.path ?? entry.name, TILE_NAME_COLUMNS)
              const key = item ? `open-${item.path}` : `pending-${entry.runDir}`
              const selection: GameArtSelection = { runDir: entry.runDir, ...(item && { path: item.path }) }
              return (
                <Box key={`tile-${key}`} flexDirection="column" width={TILE_COLUMNS} padding={0.5} borderStyle="round" borderColor={isOn ? 'claude' : 'promptBorder'} borderDimColor={!isOn}>
                  {view(covers[slot] ?? {}, 0, `cover-${key}`, name)}
                  <Button key={key} plain onPress={() => update($, selectedAtom, () => selection)}>
                    <Text bold={isOn}>{name}</Text>
                  </Button>
                  <Text size="caption" dimColor={item !== undefined} color={item ? undefined : 'warning'}>
                    {item ? `${item.width}x${item.height}` : `choose: ${optionsOf(entry)}`}
                  </Text>
                </Box>
              )
            })}
          </Box>
        )}
        {visible.length < tiles.length && (
          <Button key="show-all" onPress={() => update($, isExpandedAtom, () => true)}>{`show all ${tiles.length}`}</Button>
        )}
      </Box>
    )
  }

  const pending = gallery.filter(isPending)
  const sections = savedByKind(gallery, PANE_SAVED_LIMIT)
  const columns = Math.max(24, available)
  const isWide = columns >= WIDE_COLUMNS
  const listWidth = isWide ? Math.min(LIST_MAX_COLUMNS, Math.floor(columns * 0.4)) : columns
  const detailWidth = isWide ? columns - listWidth - 1 : columns
  // Largura útil de dentro de uma caixa com borda e uma coluna de respiro de cada lado.
  const inner = (width: number) => Math.max(8, width - 4)
  const nameWidth = Math.min(
    NAME_MAX_COLUMNS,
    Math.max(8, ...pending.map(entry => entry.name.length), ...sections.flatMap(section => section.rows.map(row => fileName(row.item.path).length))),
  )
  const marker = (isOn: boolean) => (isOn ? '▸ ' : '  ')
  // Marcador, nome, tamanho (9) e data (11): a data só entra se a linha inteira couber, para nunca quebrar.
  const showDate = inner(listWidth) >= 2 + nameWidth + 1 + 9 + 11
  const when = (id: string) => (showDate ? ` ${whenOf(id)}` : '')
  const optionColumns = Math.max(8, Math.floor((inner(detailWidth) - 2 * (shown.length - 1)) / Math.max(1, shown.length)))
  const isApproximate = !kittyGraphics && !isBeside && !(await isTrueColor($))

  const list = (
    <Box key="list" flexDirection="column" width={listWidth} borderStyle="round" borderDimColor paddingX={1}>
      {pending.length > 0 && <Text bold color="warning">choose a variant</Text>}
      {pending.map(entry => {
        const isOn = isSelected(detail, entry)
        return (
          <Button key={`pending-${entry.runDir}`} plain onPress={() => update($, selectedAtom, () => ({ runDir: entry.runDir }))}>
            <Text bold={isOn}>{marker(isOn)}{cell(entry.name, nameWidth)}</Text> <Text dimColor>{`${optionsOf(entry)}`.padEnd(9)}{when(entry.id)}</Text>
          </Button>
        )
      })}
      {sections.map(section => (
        <Box key={`kind-${section.kind}`} flexDirection="column" marginTop={pending.length > 0 || section !== sections[0] ? 1 : 0}>
          <Text bold>{KIND_SPECS[section.kind].folder} <Text dimColor>({section.rows.length})</Text></Text>
          {section.rows.map(({ entry, item }) => {
            const isOn = isSelected(detail, entry, item)
            return (
              <Button key={`open-${item.path}`} plain onPress={() => update($, selectedAtom, () => ({ runDir: entry.runDir, path: item.path }))}>
                <Text bold={isOn}>{marker(isOn)}{cell(fileName(item.path), nameWidth)}</Text> <Text dimColor>{`${item.width}x${item.height}`.padEnd(9)}{when(entry.id)}</Text>
              </Button>
            )
          })}
        </Box>
      ))}
      {everything.length === 0 && <Text dimColor>Nothing generated in this project yet.</Text>}
    </Box>
  )

  return (
    <Box flexDirection="column">
      {header}
      <Box flexDirection={isWide ? 'row' : 'column-reverse'} columnGap={1} marginTop={1}>
        {list}
        <Box key="detail" flexDirection="column" width={detailWidth} borderStyle="round" borderDimColor paddingX={1}>
          {detail === undefined && <Text dimColor>Ask Claude for an asset; it shows up here.</Text>}
          {detailText}
          {detail && (
            <Box flexDirection="row" flexWrap="wrap" alignItems="flex-end" columnGap={2} marginTop={1}>
              {shown.map((variant, slot) => option(detail.entry, variant, pictures[slot] ?? {}, optionColumns))}
            </Box>
          )}
          {detail && (
            <Box flexDirection="row" columnGap={1} marginTop={1}>
              {viewer === null ? (
                <Button key="view-real" variant="primary" onPress={() => void viewFromPane($, configured, detail.entry, shown)}>
                  {shown.length > 1 ? 'view the real images' : 'view the real image'}
                </Button>
              ) : (
                <Text dimColor>{isBeside ? 'the real image is open beside; it follows what you pick here' : 'opening the real image beside...'}</Text>
              )}
            </Box>
          )}
          {saveHint}
        </Box>
      </Box>
      {isApproximate && detail !== undefined && (
        <Text dimColor>approximate colours (256-colour mode): open shows the real ones; for exact colours here, start Claude Code with COLORTERM=truecolor</Text>
      )}
    </Box>
  )
}

/** O `.catch` das tools: um erro interno vira recusa com o motivo, nunca uma exceção solta. */
function internalError($: unknown, e: unknown, next: { error: HookFailure }) {
  return { deny: `game-art failed internally (${next.error.kind}): ${next.error.message ?? 'no detail'}` }
}

export const register: Register = (on, options) => {
  const configured: Configured = {
    codexModel: typeof options.codexModel === 'string' ? options.codexModel.trim() : '',
    generationTimeoutMs: typeof options.generationTimeoutMs === 'number' ? options.generationTimeoutMs : DEFAULT_TIMEOUT_MS,
  }

  on('session.start', async ($, e, next) => {
    const tools = [
      { name: TOOL_NAME, id: TOOL_ID, description: TOOL_DESCRIPTION, inputSchema: INPUT_SCHEMA },
      { name: KEEP_NAME, id: KEEP_ID, description: KEEP_DESCRIPTION, inputSchema: KEEP_SCHEMA },
      { name: INIT_STYLE_NAME, id: INIT_STYLE_ID, description: INIT_STYLE_DESCRIPTION, inputSchema: INIT_STYLE_SCHEMA },
    ]
    for (const { id, ...spec } of tools) {
      const { tool } = await $.tool.register({ ...spec, isDeferred: false })
      // Os matchers do tool.call usam ids montados com PLUGIN_NAME; um plugin.json com outro nome deixaria a tool sem resposta.
      if (tool !== id) throw new Error(`registered as ${tool}, expected ${id}: plugin.json name must be ${PLUGIN_NAME}`)
    }
    await reportInterruptedJobs($)
    await $.command.register({ name: COMMAND, description: 'Open the game-art panel: the generated assets of this project, to view and to pick variants' })
    await refreshGallery($)
    // Um reload para o relógio; o visualizador que ficou aberto continua atendido.
    if ((await read($, viewerAtom)) !== null) followViewer($, configured)
    return next(e)
  })

  on('command.run', { command: COMMAND }, async $ => {
    await refreshGallery($)
    const opened = await $.ui.open({ id: PANE, title: PANE_TITLE })
    // O painel que não foi posto fica aberto esperando, como o engine pede: uma superfície que põe painéis o desenha
    // quando chegar. Até lá a galeria vai na resposta do comando (o render de CommandOutput a desenha).
    const text = opened.isPlaced ? PLACED_TEXT : inlineText(opened.reason, await update($, inlineRepliesAtom, count => count + 1))
    await update($, inlineAtom, () => (opened.isPlaced ? '' : text))
    return { text }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => galleryTree($, e, configured, e.props.bodyColumns, e.props.scroll?.bodyRows))

  // Só a resposta mais recente do /game-art sem painel vira a galeria; as anteriores, e qualquer uma depois que o
  // painel foi posto, ficam como o texto que são. A largura é a do viewport: o CommandOutput não informa a da coluna.
  on('ui.render', { component: 'CommandOutput', props: { command: COMMAND } }, async ($, e, next) =>
    e.props.text === (await read($, inlineAtom)) ? galleryTree($, e, configured, e.viewport?.columns ?? INLINE_COLUMNS, e.viewport?.rows) : next(e),
  )

  on('tool.call', { tool: INIT_STYLE_ID }, async ($, e) => {
    const { tool, tool_use_id, ...input } = e
    const outcome = await initStyle(hostOf($), await $.session.cwd(), input)
    if (!outcome.ok) return { deny: `game-art: ${outcome.error}` }
    return { result: `Wrote ${outcome.path}:\n${outcome.text}` }
  }).catch(internalError)

  on('tool.call', { tool: TOOL_ID }, async ($, e) => {
    const { tool, tool_use_id, ...input } = e
    let request: AssetInput
    try {
      request = parseInput(input)
    } catch (error) {
      return { deny: `game-art: ${messageOf(error)}` }
    }
    const settings = await settingsOf($, configured)
    if (request.background) {
      void runInBackground($, settings, request)
      return { result: `Started generating "${request.name}" in the background. The result arrives as a message when it finishes; the user also gets a notification. Do not wait or poll for it.` }
    }
    const plural = request.variants > 1 ? ` (${request.variants} variants)` : ''
    $.ui.status(`game-art: generating ${request.name}${plural} with Codex`)
    try {
      return await answer($, await generateAsset(hostOf($), settings, request), request.open)
    } finally {
      $.ui.status(undefined)
    }
  }).catch(internalError)

  on('tool.call', { tool: KEEP_ID }, async ($, e) => {
    const { tool, tool_use_id, ...input } = e
    let keep: KeepInput
    try {
      keep = parseKeep(input)
    } catch (error) {
      return { deny: `game-art: ${messageOf(error)}` }
    }
    return answer($, await keepVariant(hostOf($), await settingsOf($, configured), keep.run, keep.variant, keep.dest), keep.open)
  }).catch(internalError)
}
