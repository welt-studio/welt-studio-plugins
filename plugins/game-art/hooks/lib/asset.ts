// Um asset de ponta a ponta: acha o projeto, gera pelo Codex num run da pasta de trabalho, limpa com o process_image.py e grava no destino.
// Com variações, cada uma fica processada no run e só a escolhida (keep_variant) vai para o projeto.

import { backgroundOf, buildPrompt, buildRedrawPrompt, CHROMA_HEX, codexArgv, codexSaid, generatedImagesDir, threadIdOf } from './codex'
import type { Grid } from './codex'
import { absolute, ART_DIRS, engineNote, findProject, fpsOf, joinPath, sheetNote } from './engine'
import type { Engine, Sheet } from './engine'
import { answerOf, messageOf, scriptArgv } from './host'
import type { Host, RunResult } from './host'
import { KIND_SPECS } from './kinds'
import { resolveRequest } from './request'
import type { AssetInput, AssetRequest } from './request'
import { recordSaved } from './gallery'
import { loadStyle, stylePath } from './style'
import { ensureWorkdir, eventsFile, finalFile, motionFile, movingFile, newRunDir, previewFile, PROMPT_FILE, rawFile, redrawErrorFile, redrawEventsFile, redrawnFile, RUN_FILE, stillFile, VARIANTS, WORKDIR } from './workdir'
import type { Variant } from './workdir'

/** O script de pixels, relativo à raiz do plugin. */
export const PROCESS_SCRIPT = 'scripts/process_image.py'
/** O que faz a folha de uma animação, no lugar dele. */
export const ANIMATION_SCRIPT = 'scripts/process_animation.py'
/** O que põe os quadros em grade para o Codex redesenhar. */
export const MOTION_SCRIPT = 'scripts/motion_sheet.py'
/** Quantos Codex geram ao mesmo tempo (o limite que a skill hatch-pet do Codex recomenda). */
export const MAX_PARALLEL = 2

/** O uv instala o Pillow na primeira execução; depois disso o script leva segundos. */
const PROCESS_TIMEOUT_MS = 180000
const MAX_TIMEOUT_MS = 600000
const LOG_TAIL_LINES = 20

export type AssetSettings = {
  pluginRoot: string
  cwd: string
  codexHome: string
  codexModel: string
  generationTimeoutMs: number
  now: () => Date
}

/** O registro do run (run.json): o bastante para o keep_variant processar uma variação depois. */
export type RunRecord = {
  request: AssetRequest
  engine: Engine
  projectRoot: string
  styleGuide?: string
  variants: Variant[]
}

export type AssetReport = {
  path: string
  width: number
  height: number
  engine: Engine
  projectRoot: string
  runDir: string
  preview: string
  /** Numa animação: a folha gravada e o GIF que mostra o movimento. */
  animation?: Sheet & { gif: string }
  /** O guia de estilo aplicado, quando o projeto tem um. */
  styleGuide?: string
  warnings: string[]
  note: string
}

export type VariantResult =
  | { variant: Variant; ok: true; width: number; height: number; preview: string; animation?: Sheet; warnings: string[] }
  | { variant: Variant; ok: false; error: string }

export type VariantsReport = { runDir: string; styleGuide?: string; results: VariantResult[] }

export type AssetOutcome =
  | { ok: true; kind: 'asset'; report: AssetReport }
  | { ok: true; kind: 'variants'; report: VariantsReport }
  | { ok: false; error: string }

function styleLine(styleGuide: string | undefined): string {
  return styleGuide ? `Style guide applied: ${styleGuide}` : 'No style guide (.game-art/style.json); create one with init_style to keep assets consistent.'
}

/** Sem isto o Claude já tirou a pasta do repositório para "limpar", e o painel ficou sem as imagens. */
const KEEP_FOLDER = `Leave the ${WORKDIR} folder where it is: the game-art panel reads it, and its .gitignore already keeps the generated files out of git.`

function sheetLine(sheet: Sheet): string {
  return `Sprite sheet: ${sheet.frames} frames of ${sheet.frameWidth}x${sheet.frameHeight}, ${sheet.columns} columns x ${sheet.rows} rows, ${sheet.frameMs} ms each (${fpsOf(sheet)} fps).`
}

/** O que o modelo lê: o resultado de uma tool registrada é texto (ou blocos), nunca um objeto. */
export function formatReport(report: AssetReport): string {
  return [
    `Saved ${report.path} (${report.width}x${report.height} PNG).`,
    ...(report.animation ? [sheetLine(report.animation), `Animated GIF, to watch the movement: ${report.animation.gif}`] : []),
    `Engine: ${report.engine} (project root ${report.projectRoot}).`,
    `Run folder (raw generation, prompt, Codex events): ${report.runDir}`,
    KEEP_FOLDER,
    styleLine(report.styleGuide),
    ...report.warnings.map(warning => `WARNING: ${warning}`),
    report.note,
  ].join('\n')
}

export function formatVariant(result: VariantResult): string {
  if (!result.ok) return `Variant ${result.variant}: failed. ${result.error}`
  return [`Variant ${result.variant}: ${result.width}x${result.height}.`, ...(result.animation ? [sheetLine(result.animation)] : []), ...result.warnings.map(warning => `WARNING: ${warning}`)].join('\n')
}

export function formatVariants(report: VariantsReport): string {
  const kept = report.results.filter(result => result.ok).map(result => result.variant)
  return [
    `Generated ${kept.length} of ${report.results.length} variants in ${report.runDir}; nothing was saved into the project yet.`,
    KEEP_FOLDER,
    styleLine(report.styleGuide),
    kept.length > 0
      ? `Show them to the user and save the chosen one with keep_variant { "run": "${report.runDir}", "variant": "${kept[0]}" }.`
      : 'No variant came out; try again.',
  ].join('\n')
}

/** O resultado em texto puro: o que uma geração em segundo plano deixa na conversa (só blocos de texto cabem lá). */
export function outcomeText(outcome: AssetOutcome): string {
  if (!outcome.ok) return `Failed: ${outcome.error}`
  if (outcome.kind === 'asset') return `${formatReport(outcome.report)}\nPreview: ${outcome.report.preview}`
  return [formatVariants(outcome.report), ...outcome.report.results.map(result => (result.ok ? `${formatVariant(result)} Preview: ${result.preview}` : formatVariant(result)))].join('\n')
}

function tail(text: string): string {
  return text.trim().split('\n').slice(-LOG_TAIL_LINES).join('\n')
}

function failure(error: string): AssetOutcome & { ok: false } {
  return { ok: false, error }
}

/** O bruto de uma variação: um GIF quando o pedido é de animação. Um registro incompleto conta como imagem parada. */
function rawOf(request: AssetRequest | undefined, variant: Variant): string {
  return rawFile(variant, request?.animation !== undefined)
}

/** `name.png`, ou `name-2.png`, `name-3.png`... quando já existe: nunca sobrescreve arte. */
export async function freePath(host: Host, dir: string, name: string): Promise<string> {
  const taken = new Set(await host.list(dir))
  for (let index = 1; ; index++) {
    const file = index === 1 ? `${name}.png` : `${name}-${index}.png`
    if (!taken.has(file)) return joinPath(dir, file)
  }
}

/** Os arquivos do run que só uma animação tem; `redrawn` só quando o Codex redesenhou os quadros. */
export type AnimationFiles = { moving: string; still: string; redrawn?: string }

/** O que os dois scripts de imagem têm em comum. */
function imageArgs(request: AssetRequest, input: string, output: string, preview: string): string[] {
  const spec = KIND_SPECS[request.kind]
  const args = ['--input', input, '--out', output, '--preview', preview]
  if (backgroundOf(request) === 'native') args.push('--expect-alpha')
  if (request.transparent && spec.trim) args.push('--trim')
  if (spec.seamless) args.push('--seamless')
  const fitMode = spec.seamless ? 'stretch' : request.transparent ? 'contain' : 'cover'
  if (request.size) args.push('--fit', `${request.size.width}x${request.size.height}`, '--fit-mode', fitMode)
  if (request.pixelArt) args.push('--nearest')
  return args
}

export function animationArgv(pluginRoot: string, request: AssetRequest, input: string, output: string, preview: string, files: AnimationFiles): string[] {
  const args = [...imageArgs(request, input, output, preview), '--moving', files.moving, '--still', files.still, '--frames', String(request.animation?.frames)]
  if (files.redrawn !== undefined) args.push('--redrawn', files.redrawn)
  return scriptArgv(pluginRoot, ANIMATION_SCRIPT, args)
}

export function processArgv(pluginRoot: string, request: AssetRequest, input: string, output: string, preview: string): string[] {
  const spec = KIND_SPECS[request.kind]
  const args = imageArgs(request, input, output, preview)
  if (backgroundOf(request) === 'chroma') args.push('--key', CHROMA_HEX)
  if (!request.size && spec.powerOfTwo) args.push('--pot')
  return scriptArgv(pluginRoot, PROCESS_SCRIPT, args)
}

type Processed = { width: number; height: number; animation?: Sheet; warnings: string[] }

const SHEET_FIELDS = ['frames', 'columns', 'rows', 'frameWidth', 'frameHeight', 'frameMs'] as const satisfies readonly (keyof Sheet)[]

function isSheet(value: unknown): value is Sheet {
  return typeof value === 'object' && value !== null && SHEET_FIELDS.every(field => typeof (value as Record<string, unknown>)[field] === 'number')
}

function parseProcessed(stdout: string): Processed | undefined {
  const parsed = answerOf(stdout)
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const { width, height, animation, warnings = [] } = parsed as Record<string, unknown>
  if (typeof width !== 'number' || typeof height !== 'number') return undefined
  if (!Array.isArray(warnings) || warnings.some(warning => typeof warning !== 'string')) return undefined
  if (animation !== undefined && !isSheet(animation)) return undefined
  return { width, height, animation, warnings: warnings as string[] }
}

async function attempt(host: Host, argv: readonly string[], options: Parameters<Host['run']>[1], what: string): Promise<RunResult | string> {
  try {
    return await host.run(argv, options)
  } catch (error) {
    return `${what} did not finish: ${messageOf(error)}`
  }
}

/** O Codex guarda a própria cópia de cada imagem; o bruto já está no run, então a cópia sai. */
async function dropCodexCopy(host: Host, codexHome: string, stdout: string): Promise<void> {
  const threadId = threadIdOf(stdout)
  if (threadId === undefined || codexHome === '') return
  await attempt(host, ['rm', '-rf', '--', generatedImagesDir(codexHome, threadId)], {}, 'rm')
}

type Generation = { prompt: string; request: Parameters<typeof codexArgv>[1]; output: string; events: string }

/** Uma geração do Codex no run; undefined quando `output` saiu, ou o motivo. */
async function runCodex(host: Host, settings: AssetSettings, runDir: string, { prompt, request, output, events }: Generation): Promise<string | undefined> {
  const timeoutMs = Math.min(Math.max(settings.generationTimeoutMs, 1), MAX_TIMEOUT_MS)
  const codex = await attempt(host, codexArgv(runDir, request, settings.codexModel), { cwd: runDir, stdin: prompt, timeoutMs }, 'codex exec')
  if (typeof codex === 'string') return `${codex} (is the Codex CLI installed and logged in? \`codex login status\`)`
  await host.writeText(joinPath(runDir, events), codex.stdout)
  await dropCodexCopy(host, settings.codexHome, codex.stdout)
  if (codex.exitCode === 0 && (await host.exists(joinPath(runDir, output)))) return undefined
  const said = [...codexSaid(codex.stdout), codex.stderr].filter(text => text.trim() !== '').join('\n')
  return `Codex did not produce ${output} (exit ${codex.exitCode}). Codex said:\n${tail(said) || '(nothing)'}`
}

/** A grade dos quadros do GIF, gravada no run; ou o motivo de não sair. */
async function layMotion(host: Host, settings: AssetSettings, raw: string, motion: string): Promise<Grid | string> {
  const run = await attempt(host, scriptArgv(settings.pluginRoot, MOTION_SCRIPT, [raw, motion]), { timeoutMs: PROCESS_TIMEOUT_MS }, 'uv run')
  if (typeof run === 'string') return run
  const grid = run.exitCode === 0 ? (answerOf(run.stdout) as Grid | undefined) : undefined
  return grid ?? `laying the frames out failed (exit ${run.exitCode}): ${tail(run.stderr)}`
}

/** Redesenha os quadros do GIF em qualidade cheia; undefined quando saiu, ou o motivo. */
async function redraw(host: Host, settings: AssetSettings, request: AssetRequest, runDir: string, variant: Variant): Promise<string | undefined> {
  const motion = joinPath(runDir, motionFile(variant))
  const grid = await layMotion(host, settings, joinPath(runDir, rawFile(variant, true)), motion)
  if (typeof grid === 'string') return grid
  const output = redrawnFile(variant)
  return runCodex(host, settings, runDir, {
    prompt: buildRedrawPrompt(request, grid, output),
    // A tira dá o movimento; as referências do pedido, a arte que cada quadro deve ter.
    request: { references: [motion, ...request.references] },
    output,
    events: redrawEventsFile(variant),
  })
}

/** O que ficou no run do redesenho pedido: a folha, ou o aviso de que valem os quadros do GIF. */
async function redrawOutcome(host: Host, request: AssetRequest, runDir: string, variant: Variant): Promise<{ redrawn?: string; warning?: string }> {
  if (!request.animation?.refine) return {}
  const error = await host.readText(joinPath(runDir, redrawErrorFile(variant)))
  const redrawn = joinPath(runDir, redrawnFile(variant))
  // Com um motivo gravado, um arquivo que ficou de um redesenho interrompido não conta.
  if (error === undefined && (await host.exists(redrawn))) return { redrawn }
  return { warning: `the redraw in full quality did not come out, so the frames are the ones of the GIF. ${error?.trim() ?? ''}`.trim() }
}

/** Gera o bruto de uma variação; undefined quando saiu, ou o motivo. */
async function generateRaw(host: Host, settings: AssetSettings, record: RunRecord, runDir: string, variant: Variant): Promise<string | undefined> {
  const { request } = record
  const output = rawOf(request, variant)
  const failed = await runCodex(host, settings, runDir, { prompt: buildPrompt(request, record.engine, output), request, output, events: eventsFile(variant) })
  // Um redesenho que não sai não perde a animação: o processRaw segue com o GIF e avisa.
  if (failed === undefined && request.animation?.refine) {
    const reason = await redraw(host, settings, request, runDir, variant)
    // No disco, porque o keep_variant processa o run de novo depois.
    if (reason !== undefined) await host.writeText(joinPath(runDir, redrawErrorFile(variant)), `${reason}\n`)
  }
  return failed
}

/** Limpa o bruto de uma variação para `output`, com o preview no run. */
async function processRaw(
  host: Host,
  settings: AssetSettings,
  request: AssetRequest,
  runDir: string,
  variant: Variant,
  output: string,
): Promise<{ ok: true; processed: Processed; preview: string } | { ok: false; error: string }> {
  const raw = joinPath(runDir, rawOf(request, variant))
  const preview = joinPath(runDir, previewFile(variant))
  const { redrawn, warning } = await redrawOutcome(host, request, runDir, variant)
  const argv = request.animation
    ? animationArgv(settings.pluginRoot, request, raw, output, preview, { moving: joinPath(runDir, movingFile(variant)), still: joinPath(runDir, stillFile(variant)), redrawn })
    : processArgv(settings.pluginRoot, request, raw, output, preview)
  const run = await attempt(host, argv, { timeoutMs: PROCESS_TIMEOUT_MS }, 'uv run')
  if (typeof run === 'string') return { ok: false, error: `${run} (is uv installed? https://docs.astral.sh/uv/). The raw image is at ${raw}` }
  const processed = run.exitCode === 0 ? parseProcessed(run.stdout) : undefined
  if (processed === undefined) {
    return { ok: false, error: `processing the image failed (exit ${run.exitCode}). The raw image is at ${raw}.\n${tail([run.stderr, run.stdout].join('\n'))}` }
  }
  if (warning !== undefined) processed.warnings.push(warning)
  return { ok: true, processed, preview }
}

function destinationDir(record: RunRecord, dest: string | undefined): string {
  return dest ? absolute(record.projectRoot, dest) : joinPath(record.projectRoot, ART_DIRS[record.engine], KIND_SPECS[record.request.kind].folder)
}

/** Roda `work` sobre os itens com no máximo `limit` ao mesmo tempo, mantendo a ordem dos resultados. */
export async function inPool<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const lane = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
  return results
}

async function saveInto(host: Host, settings: AssetSettings, record: RunRecord, runDir: string, variant: Variant, dest: string | undefined): Promise<AssetOutcome> {
  const path = await freePath(host, destinationDir(record, dest), record.request.name)
  const done = await processRaw(host, settings, record.request, runDir, variant, path)
  if (!done.ok) return failure(done.error)
  const { width, height, animation, warnings } = done.processed
  await recordSaved(host, runDir, { path, width, height, variant })
  return {
    ok: true,
    kind: 'asset',
    report: {
      path,
      width,
      height,
      engine: record.engine,
      projectRoot: record.projectRoot,
      runDir,
      preview: done.preview,
      styleGuide: record.styleGuide,
      animation: animation && { ...animation, gif: joinPath(runDir, rawFile(variant, true)) },
      warnings,
      note: [engineNote(record.engine, record.request.pixelArt), animation ? sheetNote(record.engine, animation) : ''].filter(Boolean).join('\n'),
    },
  }
}

export async function generateAsset(host: Host, settings: AssetSettings, input: AssetInput): Promise<AssetOutcome> {
  const project = await findProject(host, settings.cwd)
  let guide
  let request: AssetRequest
  try {
    guide = await loadStyle(host, project.root)
    request = resolveRequest(input, guide, settings.cwd, project.root)
  } catch (error) {
    return failure(messageOf(error))
  }
  for (const path of request.references) {
    if (!(await host.exists(path))) return failure(`reference image not found: ${path}`)
  }

  await ensureWorkdir(host, project.root)
  const runDir = await newRunDir(host, project.root, request.name, settings.now())
  const record: RunRecord = {
    request,
    engine: project.engine,
    projectRoot: project.root,
    styleGuide: guide ? stylePath(project.root) : undefined,
    variants: VARIANTS.slice(0, input.variants),
  }
  // Gravados antes do Codex: o registro, e o diretório do run, que o `codex -C` exige existir.
  await host.writeText(joinPath(runDir, RUN_FILE), `${JSON.stringify(record, null, 2)}\n`)
  await host.writeText(joinPath(runDir, PROMPT_FILE), `${buildPrompt(request, project.engine, rawOf(request, 'a'))}\n`)

  const generated = await inPool(record.variants, MAX_PARALLEL, async variant => ({ variant, error: await generateRaw(host, settings, record, runDir, variant) }))

  if (record.variants.length === 1) {
    const only = generated[0]
    if (only?.error !== undefined) return failure(`${only.error}\nRun folder: ${runDir}`)
    return saveInto(host, settings, record, runDir, 'a', request.dest)
  }

  const results = await Promise.all(
    generated.map(async ({ variant, error }): Promise<VariantResult> => {
      if (error !== undefined) return { variant, ok: false, error }
      const done = await processRaw(host, settings, request, runDir, variant, joinPath(runDir, finalFile(variant)))
      if (!done.ok) return { variant, ok: false, error: done.error }
      return { variant, ok: true, ...done.processed, preview: done.preview }
    }),
  )
  return { ok: true, kind: 'variants', report: { runDir, styleGuide: record.styleGuide, results } }
}

/** Grava no projeto a variação escolhida de um run. */
export async function keepVariant(host: Host, settings: AssetSettings, runDir: string, variant: Variant, dest: string | undefined): Promise<AssetOutcome> {
  const text = await host.readText(joinPath(runDir, RUN_FILE))
  if (text === undefined) return failure(`${runDir} is not a game-art run (no ${RUN_FILE})`)
  let record: RunRecord
  try {
    record = JSON.parse(text) as RunRecord
  } catch (error) {
    return failure(`${joinPath(runDir, RUN_FILE)} is not valid JSON: ${messageOf(error)}`)
  }
  if (!record.variants.includes(variant)) return failure(`this run has variants ${record.variants.join(', ')}, not ${variant}`)
  const raw = rawOf(record.request, variant)
  if (!(await host.exists(joinPath(runDir, raw)))) return failure(`variant ${variant} of this run did not come out (no ${raw})`)
  return saveInto(host, settings, record, runDir, variant, dest ?? record.request.dest)
}
