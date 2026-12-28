import { describe, expect, test } from 'claude-code/testing'

import { formatReport, generateAsset, inPool, keepVariant, MAX_PARALLEL, processArgv } from './lib/asset'
import type { AssetOutcome, AssetReport } from './lib/asset'
import type { AssetSettings } from './lib/asset'
import { buildPrompt, codexArgv, codexSaid, threadIdOf } from './lib/codex'
import { findProject } from './lib/engine'
import type { Host, RunOptions, RunResult } from './lib/host'
import { openersFor, openImage, reportBlocks } from './lib/preview'
import { parseInput, resolveRequest } from './lib/request'
import { unchoose } from './lib/gallery'
import { cell, detailOf, filterKind, kindsIn, optionsOf, relativeTo, savedByKind, shownOf, summaryOf, tileName, tilesOf } from './lib/panel'
import { makePanelImages } from './lib/pictures'
import { openBeside, showOf, syncViewer, viewOver } from './lib/viewer'
import { parsePixels, PIXELS_SIDE, rasterOf, SVG_SOURCE_LIMIT } from './lib/raster'
import type { Cells, Pixels } from './lib/raster'
import { initStyle, loadStyle } from './lib/style'

const THREAD = '01a1262e-2137-7133-b979-7667e6d96566'
const NOW = new Date(2026, 9, 10, 11, 20, 5)
const RUN = '/games/demo/.game-art/runs/hero/20261010-112005'
const SETTINGS: AssetSettings = {
  pluginRoot: '/plugin',
  cwd: '/games/demo/scenes',
  codexHome: '/home/me/.codex',
  codexModel: '',
  generationTimeoutMs: 300000,
  now: () => NOW,
}
const CODEX_EVENTS = [
  JSON.stringify({ type: 'thread.started', thread_id: THREAD }),
  JSON.stringify({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'Saved raw.png' } }),
].join('\n')
const ok = (stdout = ''): RunResult => ({ exitCode: 0, stdout, stderr: '' })

type Call = { argv: readonly string[]; options?: RunOptions }

/** Um disco de mentira: `files` são os caminhos que existem; a listagem de um diretório sai deles. */
function fakeHost(
  files: string[],
  answer: (argv: readonly string[], files: Set<string>, options?: RunOptions) => RunResult,
  texts: Record<string, string> = {},
): Host & { calls: Call[]; written: Map<string, string> } {
  const present = new Set([...files, ...Object.keys(texts)])
  const calls: Call[] = []
  const written = new Map<string, string>()
  return {
    calls,
    written,
    writeText: async (path, text) => {
      written.set(path, text)
      present.add(path)
    },
    run: async (argv, options) => {
      calls.push({ argv, options })
      return answer(argv, present, options)
    },
    exists: async path => present.has(path),
    readText: async path => written.get(path) ?? texts[path],
    readBase64: async path => (present.has(path) ? `base64:${path}` : undefined),
    // Diretórios existem implícitos: a primeira parte de cada caminho abaixo de `dir`.
    list: async dir => [...new Set([...present].filter(path => path.startsWith(`${dir}/`)).map(path => path.slice(dir.length + 1).split('/')[0] ?? ''))],
  }
}

/** Codex grava o raw.png no run; o script de pixels responde o tamanho; o rm limpa a cópia do Codex. */
function happyPath(argv: readonly string[], files: Set<string>, options?: RunOptions): RunResult {
  if (argv[0] === 'codex') {
    files.add(`${argv[argv.indexOf('-C') + 1]}/${/as (raw-\w\.png)/.exec(options?.stdin ?? '')?.[1] ?? 'raw-a.png'}`)
    return ok(CODEX_EVENTS)
  }
  if (argv[0] === 'uv') return ok('{"width": 64, "height": 96, "warnings": []}\n')
  if (argv[0] === 'rm') return ok()
  return { exitCode: 127, stdout: '', stderr: `unexpected ${argv[0]}` }
}

/** O relatório de um asset salvo, ou undefined. */
const saved = (outcome: AssetOutcome): AssetReport | undefined => (outcome.ok && outcome.kind === 'asset' ? outcome.report : undefined)

const input = (fields: Record<string, unknown>) => parseInput({ prompt: 'a knight', name: 'hero', kind: 'sprite', ...fields })
const request = (fields: Record<string, unknown>) => resolveRequest(input(fields), undefined, SETTINGS.cwd, '/games/demo')

describe('request', () => {
  test('fills the kind defaults', () => {
    expect(request({}).transparent).toBe(true)
    expect(request({ kind: 'texture' }).transparent).toBe(false)
    expect(request({ kind: 'texture', transparent: true }).transparent).toBe(true)
  })

  test('an animation takes the defaults, and refuses textures and counts the generator does not make', () => {
    expect(request({ animation: {} }).animation).toEqual({ frames: 8, frameMs: 120, refine: false })
    expect(request({ animation: { frames: 4, frameMs: 200 } }).animation).toEqual({ frames: 4, frameMs: 200, refine: false })
    expect(request({ animation: { refine: true }, references: ['a.png'] }).animation?.refine).toBe(true)
    expect(request({ animation: { refine: true }, references: ['a.png'], pixelArt: true }).animation?.refine).toBe(false)
    expect(() => request({ animation: { frames: 17 } })).toThrow('animation.frames must be an integer from 2 to 16')
    expect(() => request({ animation: { frameMs: 5 } })).toThrow('animation.frameMs')
    expect(() => request({ animation: true })).toThrow('must be an object')
    expect(() => request({ kind: 'texture', animation: {} })).toThrow('does not work with kind texture')
  })

  test('rejects bad names, kinds and half sizes', () => {
    expect(() => request({ name: '../hero' })).toThrow('name')
    expect(() => request({ kind: 'model' })).toThrow('kind')
    expect(() => request({ width: 64 })).toThrow('width and height')
    expect(() => request({ width: 0, height: 10 })).toThrow('width')
  })
})

describe('engine detection', () => {
  const none = () => ok()
  test('finds Godot, Unity and Unreal projects above the session directory', async () => {
    expect(await findProject(fakeHost(['/games/demo/project.godot'], none), '/games/demo/scenes')).toEqual({ engine: 'godot', root: '/games/demo' })
    expect(await findProject(fakeHost(['/games/demo/Assets', '/games/demo/ProjectSettings/ProjectVersion.txt'], none), '/games/demo/Assets/Scripts')).toEqual({
      engine: 'unity',
      root: '/games/demo',
    })
    expect(await findProject(fakeHost(['/games/demo/Demo.uproject'], none), '/games/demo/Source')).toEqual({ engine: 'unreal', root: '/games/demo' })
  })

  test('falls back to the session directory', async () => {
    expect(await findProject(fakeHost([], none), '/work/art')).toEqual({ engine: 'none', root: '/work/art' })
  })
})

describe('codex', () => {
  test('pixel art asks for a flat magenta background; other transparency asks the tool for it', () => {
    expect(buildPrompt(request({ pixelArt: true }), 'godot', 'raw-a.png')).toContain('pure magenta #FF00FF')
    expect(buildPrompt(request({}), 'godot', 'raw-a.png')).toContain('transparent_background set to true')
    expect(buildPrompt(request({ kind: 'background' }), 'unity', 'raw-a.png')).toContain('fully opaque')
    expect(buildPrompt(request({ width: 1920, height: 1080 }), 'godot', 'raw-a.png')).toContain('16:9 aspect ratio')
  })

  test('the prompt goes through stdin, before the -i references; no session rollout is kept', () => {
    expect(codexArgv(RUN, { references: ['/ref/a.png', '/ref/b.png'] }, 'gpt-x')).toEqual([
      'codex', 'exec', '--skip-git-repo-check', '--ephemeral', '--json', '-s', 'workspace-write', '-C', RUN, '-m', 'gpt-x', '-', '-i', '/ref/a.png', '-i', '/ref/b.png',
    ])
  })

  test('reads the thread id only when it is a UUID, and what Codex said', () => {
    expect(threadIdOf(CODEX_EVENTS)).toBe(THREAD)
    expect(threadIdOf(JSON.stringify({ type: 'thread.started', thread_id: '../../etc' }))).toBeUndefined()
    expect(threadIdOf('not json')).toBeUndefined()
    expect(codexSaid(`${CODEX_EVENTS}\n${JSON.stringify({ type: 'error', message: 'quota exceeded' })}`)).toEqual(['Saved raw.png', 'quota exceeded'])
    const items = [{ type: 'error', message: 'stream lost' }, { type: 'error', message: 'old config', severity: 'warning' }]
    expect(codexSaid(items.map(item => JSON.stringify({ type: 'item.completed', item })).join('\n'))).toEqual(['stream lost'])
  })
})

describe('animation', () => {
  const SHEET = { frames: 8, columns: 8, rows: 1, frameWidth: 64, frameHeight: 64, frameMs: 120 }
  const animated = (argv: readonly string[], files: Set<string>, options?: RunOptions): RunResult => {
    if (argv[0] === 'codex') files.add(`${argv[argv.indexOf('-C') + 1]}/${/as (raw-\w\.gif)/.exec(options?.stdin ?? '')?.[1]}`)
    return argv[0] === 'uv' ? ok(JSON.stringify({ width: 512, height: 64, warnings: [], animation: SHEET })) : happyPath(argv, files, options)
  }

  test('asks Codex for a transparent GIF, saves the sheet and says how to play it in the engine', async () => {
    const host = fakeHost(['/games/demo/project.godot'], animated)
    const outcome = await generateAsset(host, SETTINGS, input({ animation: {}, pixelArt: true, width: 64, height: 64 }))
    const codex = host.calls.find(call => call.argv[0] === 'codex')
    expect(codex?.argv.join(' ')).toContain('--enable image_generation_animation')
    expect(codex?.options?.stdin).toContain('{"frame_count": 8, "frame_duration_ms": 120}')
    // O GIF tem transparência própria: nem a pixel art precisa do magenta.
    expect(codex?.options?.stdin).toContain('transparent_background set to true')
    const script = host.calls.find(call => call.argv[0] === 'uv')?.argv.join(' ')
    expect(script).toContain(`process_animation.py --input ${RUN}/raw-a.gif --out /games/demo/assets/sprites/hero.png`)
    expect(script).toContain(`--expect-alpha --trim --fit 64x64 --fit-mode contain --nearest --moving ${RUN}/moving-a.webp --still ${RUN}/still-a.png --frames 8`)
    const text = formatReport(saved(outcome) as AssetReport)
    expect(text).toContain('Sprite sheet: 8 frames of 64x64, 8 columns x 1 rows, 120 ms each (8.3 fps).')
    expect(text).toContain(`${RUN}/raw-a.gif`)
    expect(text).toContain('hframes=8 and vframes=1')
  })

  test('a still image never turns the experimental feature on', () => {
    expect(codexArgv(RUN, request({}), '')).not.toContain('--enable')
  })

  test('the panel draws the movement, from the GIF', async () => {
    const entry = { name: 'hero', kind: 'sprite' as const, runDir: RUN, id: '20261010-112005', frames: 8, saved: [{ path: '/p/hero.png', width: 512, height: 64, variant: 'a' as const }], choices: [] }
    const host = fakeHost([`${RUN}/moving-a.webp`, `${RUN}/preview-a.png`], () => ok())
    await makePanelImages(host, '/plugin', [entry], async () => {})
    expect(host.calls[0]?.argv.slice(-2)).toEqual([`${RUN}/moving-a.webp`, `${RUN}/still-a.png`])
  })

  const refining = (redraws: boolean) => (argv: readonly string[], files: Set<string>, options?: RunOptions): RunResult => {
    if (argv.some(arg => arg.endsWith('motion_sheet.py'))) return ok('{"frames": 7, "columns": 4, "rows": 2, "width": 1760, "height": 880}\n')
    if (argv[0] === 'codex' && redraws && options?.stdin?.includes('redrawn-a.png')) files.add(`${RUN}/redrawn-a.png`)
    return animated(argv, files, options)
  }

  test('refine requires the still art, and leaves room for the strip of frames', () => {
    expect(() => request({ animation: { refine: true } })).toThrow('animation.refine needs references')
    expect(() => request({ animation: { refine: true }, references: [] })).toThrow('animation.refine needs references')
    expect(() => request({ animation: { refine: true }, references: ['1', '2', '3', '4', '5'] })).toThrow('at most 4 references')
    // Em pixel art o refine nem roda, então não exige nada, também quando quem diz isso é o guia.
    expect(request({ animation: { refine: true }, pixelArt: true }).animation?.refine).toBe(false)
    expect(resolveRequest(input({ animation: { refine: true } }), { pixelArt: true }, '/s', '/p').animation?.refine).toBe(false)
  })

  test('refine asks for the frames again from their grid and the still art, and processes the redrawn ones', async () => {
    const references = ['1', '2', '3', '4'].map(name => `/ref/${name}.png`)
    const host = fakeHost(['/games/demo/project.godot', ...references], refining(true))
    const outcome = await generateAsset(host, SETTINGS, input({ animation: { refine: true }, references }))
    const second = host.calls.filter(call => call.argv[0] === 'codex')[1]
    expect(second?.argv).not.toContain('--enable')
    expect(second?.argv.filter(arg => arg.endsWith('.png'))).toEqual([`${RUN}/motion-a.png`, ...references])
    expect(second?.options?.stdin).toContain('finished art of the subject: the target')
    expect(second?.options?.stdin).toContain('7 animation frames in a grid of 4 columns by 2 rows')
    expect(second?.options?.stdin).toContain('aspect ratio 2:1')
    expect(host.calls.findLast(call => call.argv[0] === 'uv')?.argv.join(' ')).toContain(`--redrawn ${RUN}/redrawn-a.png`)
    expect(saved(outcome)?.warnings).toEqual([])
  })

  test('a redraw that does not come out keeps the GIF frames and says so', async () => {
    const host = fakeHost(['/games/demo/project.godot', '/ref/a.png'], refining(false))
    const outcome = await generateAsset(host, SETTINGS, input({ animation: { refine: true }, references: ['/ref/a.png'] }))
    expect(host.calls.findLast(call => call.argv[0] === 'uv')?.argv).not.toContain('--redrawn')
    expect(saved(outcome)?.warnings[0]).toContain('did not come out')
    // O motivo vai no aviso, e fica no run para o keep_variant.
    expect(saved(outcome)?.warnings[0]).toContain('Codex did not produce redrawn-a.png')
    expect(host.written.get(`${RUN}/redraw-error-a.txt`)).toContain('Codex did not produce redrawn-a.png')
  })
})

describe('processing', () => {
  test('pixel art keys the chroma, trims and scales with nearest neighbour', () => {
    const argv = processArgv('/plugin', request({ pixelArt: true, width: 32, height: 48 }), '/in.png', '/out.png', '/preview.png')
    expect(argv.slice(0, 4)).toEqual(['uv', 'run', '--quiet', '/plugin/scripts/process_image.py'])
    expect(argv).toContain('--key')
    expect(argv).toContain('--trim')
    expect(argv.join(' ')).toContain('--fit 32x48 --fit-mode contain')
    expect(argv).toContain('--nearest')
  })

  test('a sized texture stretches, so cropping never breaks the seam', () => {
    const argv = processArgv('/plugin', request({ kind: 'texture', width: 256, height: 128 }), '/in.png', '/out.png', '/preview.png')
    expect(argv.join(' ')).toContain('--seamless --fit 256x128 --fit-mode stretch')
    expect(processArgv('/plugin', request({ kind: 'sprite' }), '/in.png', '/out.png', '/preview.png')).not.toContain('--seamless')
  })

  test('a texture without a size rounds to a power of two and is never keyed', () => {
    const argv = processArgv('/plugin', request({ kind: 'texture' }), '/in.png', '/out.png', '/preview.png')
    expect(argv).toContain('--pot')
    expect(argv).toContain('--seamless')
    expect(argv).not.toContain('--key')
    expect(argv).not.toContain('--trim')
  })
})

describe('generateAsset', () => {
  test('saves into the engine art folder and reports the size', async () => {
    const host = fakeHost(['/games/demo/project.godot'], happyPath)
    const outcome = await generateAsset(host, SETTINGS, input({ pixelArt: true }))
    expect(outcome).toEqual({
      ok: true,
      kind: 'asset',
      report: expect.objectContaining({ path: '/games/demo/assets/sprites/hero.png', width: 64, height: 96, engine: 'godot', runDir: RUN, warnings: [] }),
    })
    const codex = host.calls.find(call => call.argv[0] === 'codex')
    expect(codex?.options?.cwd).toBe(RUN)
    expect(codex?.options?.stdin).toContain('Godot game')
    expect(codex?.options?.timeoutMs).toBe(300000)
  })

  test('the run lives in the project work folder, which git and Godot ignore', async () => {
    const host = fakeHost(['/games/demo/project.godot'], happyPath)
    await generateAsset(host, SETTINGS, input({}))
    expect(host.written.get('/games/demo/.game-art/.gitignore')).toBe('runs/\nconcepts/\n')
    expect(host.written.get('/games/demo/.game-art/.gdignore')).toBe('')
    expect(host.written.get(`${RUN}/prompt.txt`)).toContain('Subject: a knight')
    expect(host.written.get(`${RUN}/codex-a.jsonl`)).toBe(CODEX_EVENTS)
  })

  test('existing markers are kept, and a second run in the same second gets its own folder', async () => {
    const host = fakeHost(['/games/demo/project.godot', '/games/demo/.game-art/.gitignore', `${RUN}/raw-a.png`], happyPath)
    const outcome = await generateAsset(host, SETTINGS, input({}))
    expect(host.written.has('/games/demo/.game-art/.gitignore')).toBe(false)
    expect(saved(outcome)?.runDir).toBe(`${RUN}-2`)
  })

  test('a .gitignore from an earlier version is updated; an edited one is kept; the report says to leave the folder', async () => {
    const path = '/games/demo/.game-art/.gitignore'
    const old = fakeHost(['/games/demo/project.godot'], happyPath, { [path]: 'runs/\n' })
    const outcome = await generateAsset(old, SETTINGS, input({}))
    expect(old.written.get(path)).toBe('runs/\nconcepts/\n')
    expect(formatReport(saved(outcome) as AssetReport)).toContain('Leave the .game-art folder where it is')
    const edited = fakeHost(['/games/demo/project.godot'], happyPath, { [path]: 'runs/\nmine/\n' })
    await generateAsset(edited, SETTINGS, input({}))
    expect(edited.written.has(path)).toBe(false)
  })

  test("Codex's own copy of the image is removed", async () => {
    const host = fakeHost(['/games/demo/project.godot'], happyPath)
    await generateAsset(host, SETTINGS, input({}))
    expect(host.calls.find(call => call.argv[0] === 'rm')?.argv).toEqual(['rm', '-rf', '--', `/home/me/.codex/generated_images/${THREAD}`])
  })

  test('warnings from processing reach the report', async () => {
    const host = fakeHost([], (argv, files, options) =>
      argv[0] === 'uv' ? ok('{"width": 8, "height": 8, "warnings": ["the background bled into the art"]}') : happyPath(argv, files, options),
    )
    const outcome = await generateAsset(host, SETTINGS, input({ pixelArt: true }))
    expect(formatReport(saved(outcome) as AssetReport)).toContain('WARNING: the background bled into the art')
  })

  test('never overwrites existing art', async () => {
    const host = fakeHost(['/games/demo/project.godot', '/games/demo/assets/sprites/hero.png', '/games/demo/assets/sprites/hero-2.png'], happyPath)
    const outcome = await generateAsset(host, SETTINGS, input({}))
    expect(saved(outcome)?.path).toBe('/games/demo/assets/sprites/hero-3.png')
  })

  test('dest overrides the folder, relative to the project root', async () => {
    const host = fakeHost(['/games/demo/Demo.uproject'], happyPath)
    const outcome = await generateAsset(host, SETTINGS, input({ dest: 'Raw/Heroes' }))
    expect(saved(outcome)?.path).toBe('/games/demo/Raw/Heroes/hero.png')
  })

  test('a missing reference stops before Codex runs', async () => {
    const host = fakeHost(['/games/demo/project.godot'], happyPath)
    const outcome = await generateAsset(host, SETTINGS, input({ references: ['seeds/hero.png'] }))
    expect(outcome).toEqual({ ok: false, error: 'reference image not found: /games/demo/scenes/seeds/hero.png' })
    expect(host.calls).toEqual([])
  })

  test('Codex that ends without the PNG is reported with what it said', async () => {
    const host = fakeHost([], argv =>
      argv[0] === 'codex' ? ok(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Refused: content policy' } })) : ok(),
    )
    const outcome = await generateAsset(host, SETTINGS, input({}))
    expect(outcome.ok).toBe(false)
    expect(!outcome.ok && outcome.error).toContain('Refused: content policy')
  })

  test('a Codex timeout is reported, not thrown', async () => {
    const host: Host = {
      ...fakeHost([], happyPath),
      run: async () => {
        throw new Error('timed out after 300000 ms')
      },
    }
    const outcome = await generateAsset(host, SETTINGS, input({}))
    expect(!outcome.ok && outcome.error).toContain('codex exec did not finish: timed out')
  })

  test('a failed processing step keeps the raw path in the error', async () => {
    const host = fakeHost([], (argv, files, options) => (argv[0] === 'uv' ? { exitCode: 1, stdout: '', stderr: 'OSError: cannot identify image' } : happyPath(argv, files, options)))
    const outcome = await generateAsset(host, SETTINGS, input({}))
    expect(!outcome.ok && outcome.error).toContain(`/games/demo/scenes/.game-art/runs/hero/20261010-112005/raw-a.png`)
    expect(!outcome.ok && outcome.error).toContain('cannot identify image')
  })
})

describe('preview', () => {
  const report = {
    path: '/games/demo/assets/sprites/hero.png',
    width: 64,
    height: 96,
    engine: 'godot' as const,
    projectRoot: '/games/demo',
    runDir: RUN,
    preview: `${RUN}/preview-a.png`,
    warnings: [],
    note: 'note',
  }

  test('the answer carries the preview image when it can be read, and text alone otherwise', async () => {
    const withPreview = await reportBlocks(fakeHost([`${RUN}/preview-a.png`], () => ok()), report)
    expect(withPreview).toEqual([
      { type: 'text', text: expect.stringContaining('Saved /games/demo/assets/sprites/hero.png') },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: `base64:${RUN}/preview-a.png` } },
    ])
    expect(await reportBlocks(fakeHost([], () => ok()), report)).toHaveLength(1)
  })

  test('tries VS Code first where it is the editor, then the viewer of the system', () => {
    expect(openersFor(undefined, 'vscode', 'Linux version 6.18 (microsoft-standard-WSL2)')).toEqual(['vscode', 'wsl'])
    // A extensão do VS Code não define TERM_PROGRAM: a superfície decide.
    expect(openersFor('vscode', undefined, 'Linux version 6.18 (microsoft-standard-WSL2)')).toEqual(['vscode', 'wsl'])
    expect(openersFor('vscode', undefined, 'Linux version 6.8.0-generic')).toEqual(['vscode', 'xdg'])
    expect(openersFor('terminal', undefined, 'Linux version 6.18.40.1-microsoft-standard-WSL2')).toEqual(['wsl'])
    expect(openersFor(undefined, 'xterm', 'Linux version 6.8.0-generic')).toEqual(['xdg'])
  })

  test('on WSL the path is converted and handed to explorer.exe, whatever its exit code', async () => {
    const host = fakeHost([], argv => (argv[0] === 'wslpath' ? ok('\\\\wsl.localhost\\Ubuntu\\hero.png\n') : { exitCode: 1, stdout: '', stderr: '' }))
    expect(await openImage(host, ['wsl'], '/home/me/hero.png')).toBeUndefined()
    expect(host.calls.map(call => call.argv)).toEqual([
      ['wslpath', '-w', '/home/me/hero.png'],
      ['explorer.exe', '\\\\wsl.localhost\\Ubuntu\\hero.png'],
    ])
  })

  const DEAD_SOCKET = { exitCode: 1, stdout: '', stderr: 'Unable to connect to VS Code server: Error in request.\nError: connect ENOENT /run/user/1000/vscode-ipc.sock\n  at PipeConnectWrap' }

  test('a VS Code without its socket falls back to the Windows viewer', async () => {
    const host = fakeHost([], argv => (argv[0] === 'code' ? DEAD_SOCKET : argv[0] === 'wslpath' ? ok('C:\\hero.png\n') : { exitCode: 1, stdout: '', stderr: '' }))
    expect(await openImage(host, ['vscode', 'wsl'], '/x.png')).toBeUndefined()
    expect(host.calls.map(call => call.argv[0])).toEqual(['code', 'wslpath', 'explorer.exe'])
  })

  test('when no viewer opens, one warning names each reason without the stack trace', async () => {
    const host = fakeHost([], argv => (argv[0] === 'code' ? DEAD_SOCKET : { exitCode: 3, stdout: '', stderr: '' }))
    expect(await openImage(host, ['vscode', 'xdg'], '/x.png')).toBe(
      'could not open /x.png (VS Code: Unable to connect to VS Code server: Error in request.; xdg-open: exit 3)',
    )
    const broken: Host = { ...host, run: async () => { throw new Error('ENOENT code') } }
    expect(await openImage(broken, ['vscode'], '/x.png')).toContain('ENOENT code')
  })
})

describe('style guide', () => {
  const GUIDE = '/games/demo/.game-art/style.json'
  const godot = (texts: Record<string, string>) => fakeHost(['/games/demo/project.godot'], happyPath, texts)

  test('fills style, pixel art, references and the size per kind; the call wins field by field', async () => {
    const guide = { style: 'muted 16-bit', pixelArt: true, references: ['art/seed.png'], sizes: { sprite: [64, 64] } }
    const host = godot({ [GUIDE]: JSON.stringify(guide), '/games/demo/art/seed.png': '' })
    const outcome = await generateAsset(host, SETTINGS, input({ style: 'neon' }))
    const codex = host.calls.find(call => call.argv[0] === 'codex')
    expect(codex?.options?.stdin).toContain('Style: neon; crisp pixel art')
    expect(codex?.argv).toContain('/games/demo/art/seed.png')
    expect(host.calls.find(call => call.argv[0] === 'uv')?.argv.join(' ')).toContain('--fit 64x64')
    expect(formatReport(saved(outcome) as AssetReport)).toContain(`Style guide applied: ${GUIDE}`)
  })

  test('more references than the image tool takes are refused before generating', () => {
    const references = ['1', '2', '3', '4', '5', '6'].map(name => `${name}.png`)
    expect(() => input({ references })).toThrow(/at most 5/)
    expect(input({ references: references.slice(1) }).references).toHaveLength(5)
  })

  test('call references replace the guide ones and are relative to the session', () => {
    const resolved = resolveRequest(input({ references: ['seed.png'] }), { references: ['art/a.png'] }, '/games/demo/scenes', '/games/demo')
    expect(resolved.references).toEqual(['/games/demo/scenes/seed.png'])
  })

  test('a broken guide stops the generation with the reason', async () => {
    const broken = godot({ [GUIDE]: '{ "style": "x", "pixelart": true }' })
    const outcome = await generateAsset(broken, SETTINGS, input({}))
    expect(!outcome.ok && outcome.error).toContain('unknown field pixelart')
    expect(broken.calls).toEqual([])
    const invalid = await generateAsset(godot({ [GUIDE]: '{ nope' }), SETTINGS, input({}))
    expect(!invalid.ok && invalid.error).toContain('is not valid JSON')
    const badSize = await loadStyle(godot({ [GUIDE]: '{ "sizes": { "mesh": [1, 1] } }' }), '/games/demo').catch((error: Error) => error.message)
    expect(badSize).toContain('sizes.mesh is not a kind')
  })

  test('init_style writes the guide once and refuses to replace it silently', async () => {
    const host = godot({ '/games/demo/art/seed.png': '' })
    const first = await initStyle(host, '/games/demo/scenes', { style: 'muted 16-bit', pixelArt: true, references: ['art/seed.png'], sizes: { icon: [32, 32] } })
    expect(first.ok && first.path).toBe(GUIDE)
    expect(JSON.parse(host.written.get(GUIDE) ?? '')).toEqual({ style: 'muted 16-bit', pixelArt: true, references: ['art/seed.png'], sizes: { icon: [32, 32] } })
    const again = await initStyle(host, '/games/demo/scenes', { style: 'other' })
    expect(!again.ok && again.error).toContain('pass overwrite: true')
    expect((await initStyle(host, '/games/demo/scenes', { style: 'other', overwrite: true })).ok).toBe(true)
    expect(await loadStyle(host, '/games/demo')).toEqual(expect.objectContaining({ style: 'other' }))
  })

  test('init_style checks the references exist', async () => {
    const outcome = await initStyle(godot({}), '/games/demo', { references: ['missing.png'] })
    expect(!outcome.ok && outcome.error).toBe('reference image not found: /games/demo/missing.png')
  })
})

describe('variants', () => {
  test('never runs more than MAX_PARALLEL at once and keeps the order', async () => {
    let running = 0
    let peak = 0
    const results = await inPool([1, 2, 3], MAX_PARALLEL, async item => {
      running++
      peak = Math.max(peak, running)
      await Promise.resolve()
      running--
      return item * 10
    })
    expect(results).toEqual([10, 20, 30])
    expect(peak).toBe(MAX_PARALLEL)
  })

  test('three variants: three Codex runs, each processed inside the run, none in the project', async () => {
    const host = fakeHost(['/games/demo/project.godot'], happyPath)
    const outcome = await generateAsset(host, SETTINGS, input({ variants: 3 }))
    expect(outcome.ok && outcome.kind).toBe('variants')
    const outs = host.calls.filter(call => call.argv[0] === 'uv').map(call => call.argv[call.argv.indexOf('--out') + 1])
    expect(outs).toEqual([`${RUN}/final-a.png`, `${RUN}/final-b.png`, `${RUN}/final-c.png`])
    expect(JSON.parse(host.written.get(`${RUN}/run.json`) ?? '{}').variants).toEqual(['a', 'b', 'c'])
  })

  test('one failed variant does not sink the others', async () => {
    const host = fakeHost(['/games/demo/project.godot'], (argv, files, options) =>
      argv[0] === 'codex' && options?.stdin?.includes('raw-b.png') ? ok('') : happyPath(argv, files, options),
    )
    const outcome = await generateAsset(host, SETTINGS, input({ variants: 2 }))
    if (!outcome.ok || outcome.kind !== 'variants') throw new Error('expected variants')
    expect(outcome.report.results.map(result => result.ok)).toEqual([true, false])
  })

  test('keep_variant refuses a folder that is not a run, and a variant the run does not have', async () => {
    const host = fakeHost([], happyPath, { [`${RUN}/run.json`]: JSON.stringify({ variants: ['a', 'b'] }) })
    expect(await keepVariant(host, SETTINGS, '/elsewhere', 'a', undefined)).toEqual({ ok: false, error: '/elsewhere is not a game-art run (no run.json)' })
    const wrong = await keepVariant(host, SETTINGS, RUN, 'c', undefined)
    expect(!wrong.ok && wrong.error).toBe('this run has variants a, b, not c')
    const missing = await keepVariant(host, SETTINGS, RUN, 'b', undefined)
    expect(!missing.ok && missing.error).toContain('did not come out')
  })
})

describe('terminal picture', () => {
  const [RED, BLUE, CLEAR] = [[255, 0, 0, 255], [0, 0, 255, 255], [0, 0, 0, 0]]
  const DEFAULT = 0x01000000
  const image = (width: number, pixels: number[][]): Pixels =>
    parsePixels(JSON.stringify({ width, height: pixels.length / width, rgba: btoa(String.fromCharCode(...pixels.flat())) }))!
  const wordsOf = (raster: Cells) => [...new Uint32Array(Uint8Array.from(atob(raster.cells), char => char.charCodeAt(0)).buffer)]
  /** Cada célula como `glifo texto fundo`, com as cores em hexadecimal. */
  const cellsOf = (raster: Cells) =>
    wordsOf(raster).flatMap((word, index, all) => (index % 3 ? [] : [`${String.fromCharCode(word)} ${all[index + 1]!.toString(16)} ${all[index + 2]!.toString(16)}`]))

  test('refuses a file that does not add up', () => {
    expect(parsePixels(JSON.stringify({ width: 4, height: 4, rgba: btoa('xx') }))).toBeUndefined()
    expect(parsePixels('not json')).toBeUndefined()
    expect(parsePixels(undefined)).toBeUndefined()
  })

  test('small art keeps square pixels: one column by half a row, enlarged by whole factors only', () => {
    const art = image(2, [RED, BLUE, BLUE, RED])
    expect(cellsOf(rasterOf(art, 3, 9))).toEqual(['▀ ff0000 ff', '▀ ff ff0000'])
    const doubled = rasterOf(art, 5, 9)
    expect([doubled.columns, doubled.rows]).toEqual([4, 2])
    expect(cellsOf(doubled)).toEqual(['█ ff0000 ff0000', '█ ff0000 ff0000', '█ ff ff', '█ ff ff', '█ ff ff', '█ ff ff', '█ ff0000 ff0000', '█ ff0000 ff0000'])
  })

  test('a larger image gets four subpixels per cell, split where the two colours fit best', () => {
    // 4x4 em duas colunas por uma linha: cada subpixel são 1x2 pixels.
    const row = [RED, BLUE, BLUE, BLUE]
    expect(cellsOf(rasterOf(image(4, [...row, ...row, ...row, ...row]), 2, 1))).toEqual(['▌ ff0000 ff', '█ ff ff'])
  })

  test('transparency is the terminal background, never its text colour', () => {
    const row = [RED, CLEAR, CLEAR, CLEAR]
    expect(cellsOf(rasterOf(image(4, [...row, ...row, ...row, ...row]), 2, 1))).toEqual([`▌ ff0000 ${DEFAULT.toString(16)}`, `  ${DEFAULT.toString(16)} ${DEFAULT.toString(16)}`])
    // Altura ímpar: a metade de baixo da última linha está fora da imagem.
    expect(cellsOf(rasterOf(image(1, [RED]), 1, 1))).toEqual([`▀ ff0000 ${DEFAULT.toString(16)}`])
  })

  test('keeps the aspect within the columns and the rows', () => {
    const wide = image(200, Array.from({ length: 200 * 100 }, () => RED))
    expect([rasterOf(wide, 80, 24).columns, rasterOf(wide, 80, 24).rows]).toEqual([80, 20])
    expect([rasterOf(wide, 150, 24).columns, rasterOf(wide, 150, 24).rows]).toEqual([96, 24])
  })
})

describe('panel', () => {
  const saved = (path: string) => ({ path, width: 32, height: 32, variant: 'a' as const })
  const barrel = { name: 'barrel', kind: 'sprite' as const, runDir: '/r/barrel/2', id: '20261010-151126', saved: [saved('/p/assets/sprites/barrel.png')], choices: [] }
  const coin = { name: 'coin', kind: 'icon' as const, runDir: '/r/coin/1', id: '20261010-112527', saved: [saved('/p/assets/icons/coin.png')], choices: [] }
  const chest = { name: 'chest', kind: 'icon' as const, runDir: '/r/chest/3', id: '20261010-152618', saved: [], choices: ['a' as const, 'b' as const] }

  test('with nothing selected: the first pending choice, else the newest asset', () => {
    expect(detailOf([chest, barrel, coin], null)).toEqual({ kind: 'pending', entry: chest })
    expect(detailOf([barrel, coin], null)).toEqual({ kind: 'saved', entry: barrel, item: barrel.saved[0] })
    expect(detailOf([], null)).toBeUndefined()
  })

  test('a selection that no longer exists falls back to the default', () => {
    expect(detailOf([chest, coin], { runDir: '/r/coin/1', path: '/p/assets/icons/coin.png' })).toEqual({ kind: 'saved', entry: coin, item: coin.saved[0] })
    expect(detailOf([chest, coin], { runDir: '/gone', path: '/gone.png' })).toEqual({ kind: 'pending', entry: chest })
  })

  test('the kind filter keeps one kind, and shows everything when that kind is gone', () => {
    expect(kindsIn([chest, barrel, coin])).toEqual([{ kind: 'sprite', count: 1 }, { kind: 'icon', count: 2 }])
    expect(filterKind([chest, barrel, coin], 'icon')).toEqual([chest, coin])
    expect(filterKind([chest, barrel, coin], 'all')).toEqual([chest, barrel, coin])
    expect(filterKind([barrel], 'icon')).toEqual([barrel])
    // Um run que falhou não conta nem mantém o filtro.
    const failed = { ...chest, choices: [] }
    expect(kindsIn([failed, barrel])).toEqual([{ kind: 'sprite', count: 1 }])
    expect(filterKind([failed, barrel], 'icon')).toEqual([failed, barrel])
  })

  test('a run where a single variant came out still waits for the choice', () => {
    const single = { ...chest, choices: ['b' as const] }
    const detail = detailOf([single, barrel], null)
    expect(detail).toEqual({ kind: 'pending', entry: single })
    expect(shownOf(detail)).toEqual(['b'])
    expect(optionsOf(single)).toBe('1 option')
  })

  test('a long name is cut so the columns stay aligned', () => {
    expect(cell('styled_mutation.png', 8)).toBe('styled_…')
    expect(cell('coin', 8)).toBe('coin    ')
    expect(tileName('/p/styled_mutation_choice.png', 22)).toBe('styled_mutation_choice')
    expect(tileName('/p/styled_mutation_choice.png', 12)).toBe('styled_muta…')
    expect(tileName('coin', 12)).toBe('coin')
  })

  test('tiles: pending choices first, then the saved assets', () => {
    expect(tilesOf([barrel, chest, coin]).map(tile => tile.item?.path ?? tile.entry.name)).toEqual(['chest', '/p/assets/sprites/barrel.png', '/p/assets/icons/coin.png'])
  })

  test('saved assets come by kind, in the kinds order', () => {
    expect(savedByKind([chest, barrel, coin], 40).map(section => [section.kind, section.rows.map(row => row.entry.name)])).toEqual([
      ['sprite', ['barrel']],
      ['icon', ['coin']],
    ])
    expect(summaryOf([chest, barrel, coin])).toBe('2 assets · 1 to choose')
    expect(relativeTo('/p', '/p/assets/icons/coin.png')).toBe('assets/icons/coin.png')
    expect(relativeTo('/p', '/elsewhere/x.png')).toBe('/elsewhere/x.png')
  })
})

describe('panel images', () => {
  const entry = { name: 'hero', kind: 'sprite' as const, runDir: RUN, id: '20261010-112005', saved: [{ path: '/p/hero.png', width: 8, height: 8, variant: 'a' as const }], choices: ['a' as const, 'b' as const] }

  test('only the variants without a picture are made, from every source at hand', async () => {
    const host = fakeHost([`${RUN}/preview-a.png`, `${RUN}/preview-b.png`, `${RUN}/panel-b.svg`, `${RUN}/cover-b.svg`, `${RUN}/pixels-b.json`], () => ok())
    let batches = 0
    expect(await makePanelImages(host, '/plugin', [entry], async () => batches++)).toEqual({})
    expect(batches).toBe(1)
    expect(host.calls.map(call => call.argv)).toEqual([
      ['uv', 'run', '--quiet', '/plugin/scripts/panel_images.py', '--max-chars', String(SVG_SOURCE_LIMIT), '--pixels-side', String(PIXELS_SIDE), '--picture', `${RUN}/panel-a.svg`, `${RUN}/cover-a.svg`, `${RUN}/pixels-a.json`, `${RUN}/preview-a.png`, `${RUN}/final-a.png`, '/p/hero.png'],
    ])
  })

  test('nothing runs when every picture exists, and a script that fails says why', async () => {
    const done = fakeHost([`${RUN}/preview-a.png`, `${RUN}/panel-a.svg`, `${RUN}/cover-a.svg`, `${RUN}/pixels-a.json`], () => ok())
    expect(await makePanelImages(done, '/plugin', [entry], async () => {})).toEqual({})
    expect(done.calls).toEqual([])
    const broken = fakeHost([`${RUN}/preview-a.png`], () => ({ exitCode: 2, stdout: '', stderr: 'no pillow' }))
    expect(await makePanelImages(broken, '/plugin', [entry], async () => {}).catch((error: Error) => error.message)).toBe('no pillow')
    const failed = { [`${RUN}/panel-a.svg`]: 'no readable source' }
    const partial = fakeHost([`${RUN}/preview-a.png`], () => ok(JSON.stringify({ made: 0, failed })))
    expect(await makePanelImages(partial, '/plugin', [entry], async () => {})).toEqual(failed)
  })
})

describe('view', () => {
  const entry = { name: 'hero', kind: 'sprite' as const, runDir: RUN, id: '20261010-112005', saved: [{ path: '/p/hero.png', width: 8, height: 8, variant: 'a' as const }], choices: ['a' as const, 'b' as const] }
  const DIR = '/tmp/view'
  const viewer = { dir: DIR, sent: 'old', seq: 0, startedAt: 1000, isUp: true }

  test('the request lists every variant, the saved file first', () => {
    expect(JSON.parse(showOf(entry, ['a', 'b']))).toEqual({
      title: 'hero',
      runDir: RUN,
      images: [
        { variant: 'a', label: 'chosen a', isChosen: true, sources: ['/p/hero.png', `${RUN}/final-a.png`, `${RUN}/preview-a.png`] },
        { variant: 'b', label: 'option b', isChosen: false, sources: [`${RUN}/final-b.png`, `${RUN}/preview-b.png`] },
      ],
    })
  })

  test('over Claude Code it takes the terminal; a failure or a refusal becomes a warning', async () => {
    const host = fakeHost([], () => ok())
    expect(await viewOver(host, '/plugin', DIR, 'x')).toBeUndefined()
    expect(host.written.get(`${DIR}/show.json`)).toBe('x')
    expect(host.calls).toEqual([{ argv: ['uv', 'run', '--quiet', '/plugin/scripts/view_images.py', DIR, '--show', 'show.json', '--open', 'open', '--pick', 'pick.json', '--once'], options: { terminal: true } }])
    expect(await viewOver(fakeHost([], () => ({ exitCode: 1, stdout: '', stderr: '' })), '/plugin', DIR, 'x')).toContain('exit 1')
    const refused: Host = { ...fakeHost([], () => ok()), run: async () => { throw new Error('no terminal here') } }
    expect(await viewOver(refused, '/plugin', DIR, 'x')).toContain('no terminal here')
  })

  test('beside, it splits the Windows Terminal window and ends with Claude Code', async () => {
    const host = fakeHost([], argv => (argv[0] === 'sh' ? ok('/bin/uv\n42\n') : ok()))
    expect(await openBeside(host, '/plugin', 'Ubuntu', DIR, 'x')).toBe(true)
    const argv = host.calls.at(-1)?.argv.join(' ')
    expect(argv).toContain('wt.exe -w 0 split-pane')
    expect(argv).toContain(`wsl.exe -d Ubuntu --exec /bin/uv run --quiet /plugin/scripts/view_images.py ${DIR} --show show.json --open open --pick pick.json --owner 42`)
    expect(await openBeside(fakeHost([], () => ({ exitCode: 1, stdout: '', stderr: '' })), '/plugin', 'Ubuntu', DIR, 'x')).toBe(false)
  })

  test('the viewer gets what the pane shows, once, and hands back each pick once', async () => {
    const host = fakeHost(['/proc/7'], () => ok(), { [`${DIR}/open`]: '7', [`${DIR}/pick.json`]: JSON.stringify({ seq: 1, runDir: RUN, variant: 'b' }) })
    const first = await syncViewer(host, viewer, 'new', 2000)
    expect(first).toEqual({ viewer: { ...viewer, sent: 'new', seq: 1 }, pick: { runDir: RUN, variant: 'b' } })
    expect(host.written.get(`${DIR}/show.json`)).toBe('new')
    host.written.clear()
    expect(await syncViewer(host, first.viewer!, 'new', 2400)).toEqual({ viewer: first.viewer })
    expect(host.written.size).toBe(0)
  })

  test('it is over when the viewer leaves, dies or never opens', async () => {
    expect(await syncViewer(fakeHost([], () => ok()), viewer, 'new', 2000)).toEqual({ viewer: null })
    expect(await syncViewer(fakeHost([], () => ok(), { [`${DIR}/open`]: '7' }), viewer, 'new', 2000)).toEqual({ viewer: null })
    const starting = { ...viewer, isUp: false }
    expect(await syncViewer(fakeHost([], () => ok()), starting, 'new', 2000)).toEqual({ viewer: starting })
    expect((await syncViewer(fakeHost([], () => ok()), starting, 'new', 200000)).warning).toContain('did not open')
  })
})

describe('unchoose', () => {
  const SAVED_JSON = `${RUN}/saved.json`
  const record = JSON.stringify([{ path: '/games/demo/assets/icons/hero.png', width: 32, height: 32, variant: 'a' }])

  test('removes only what this run saved, with the engine sidecars that exist', async () => {
    const host = fakeHost(['/games/demo/assets/icons/hero.png', '/games/demo/assets/icons/hero.png.meta'], () => ok(), { [SAVED_JSON]: record })
    const outcome = await unchoose(host, RUN, '/games/demo/assets/icons/hero.png')
    expect(outcome).toEqual({ ok: true, removed: ['/games/demo/assets/icons/hero.png', '/games/demo/assets/icons/hero.png.meta'] })
    expect(host.calls[0]?.argv).toEqual(['rm', '-f', '--', '/games/demo/assets/icons/hero.png', '/games/demo/assets/icons/hero.png.meta'])
    expect(JSON.parse(host.written.get(SAVED_JSON) ?? '')).toEqual([])
  })

  test('never deletes a path the run did not save', async () => {
    const host = fakeHost(['/games/demo/project.godot'], () => ok(), { [SAVED_JSON]: record })
    const outcome = await unchoose(host, RUN, '/games/demo/project.godot')
    expect(outcome.ok).toBe(false)
    expect(host.calls).toEqual([])
  })
})
