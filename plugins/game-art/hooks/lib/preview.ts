// O preview: a miniatura que volta para o modelo e o arquivo aberto no visualizador de quem pediu.

import type { AssetOutcome, AssetReport, VariantsReport } from './asset'
import { formatReport, formatVariant, formatVariants } from './asset'
import { messageOf } from './host'
import type { Host, RunResult } from './host'

/**
 * Por onde abrir uma imagem: VS Code (a extensão, ou o terminal integrado, inclusive Remote-WSL), o Windows a partir do
 * WSL, ou o Linux. A extensão não define `TERM_PROGRAM`, então a superfície que desenhou o clique decide quando há uma.
 */
export type Opener = 'vscode' | 'wsl' | 'xdg'

/** Na ordem de tentativa: o VS Code pode estar sem o socket do comando `code`, e aí vale o visualizador do sistema. */
export function openersFor(surface: string | undefined, termProgram: string | undefined, procVersion: string | undefined): Opener[] {
  const system: Opener = /microsoft/i.test(procVersion ?? '') ? 'wsl' : 'xdg'
  return surface === 'vscode' || termProgram === 'vscode' ? ['vscode', system] : [system]
}

/** O motivo de um comando que falhou: só a primeira linha, o resto é stack trace. */
function reasonOf(result: RunResult): string {
  return result.stderr.trim().split('\n')[0] || `exit ${result.exitCode}`
}

async function openWith(host: Host, opener: Opener, path: string): Promise<string | undefined> {
  try {
    if (opener === 'vscode') {
      const opened = await host.run(['code', path])
      return opened.exitCode === 0 ? undefined : `VS Code: ${reasonOf(opened)}`
    }
    if (opener === 'wsl') {
      const converted = await host.run(['wslpath', '-w', path])
      if (converted.exitCode !== 0) return `wslpath: ${reasonOf(converted)}`
      // O explorer.exe sai com 1 mesmo quando abre: só o stderr (a ponte com o Windows caída) diz que falhou.
      const opened = await host.run(['explorer.exe', converted.stdout.trim()])
      return opened.stderr.trim() === '' ? undefined : `Windows: ${reasonOf(opened)}`
    }
    const opened = await host.run(['xdg-open', path])
    return opened.exitCode === 0 ? undefined : `xdg-open: ${reasonOf(opened)}`
  } catch (error) {
    return `${opener}: ${messageOf(error)}`
  }
}

/** Abre o PNG no primeiro visualizador que funcionar; devolve um aviso quando nenhum abriu, nunca lança. */
export async function openImage(host: Host, openers: readonly Opener[], path: string): Promise<string | undefined> {
  const failures: string[] = []
  for (const opener of openers) {
    const failed = await openWith(host, opener, path)
    if (failed === undefined) return undefined
    failures.push(failed)
  }
  return `could not open ${path} (${failures.join('; ')})`
}

/** Blocos como a Messages API os escreve: o engine repassa a resposta da tool assim para o modelo. */
export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: 'image/png'; data: string } }

async function imageBlock(host: Host, path: string): Promise<ContentBlock[]> {
  const data = await host.readBase64(path)
  return data === undefined ? [] : [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }]
}

/** A resposta da tool: o relatório e, quando o preview pôde ser lido, a imagem para o modelo ver. */
export async function reportBlocks(host: Host, report: AssetReport): Promise<ContentBlock[]> {
  return [{ type: 'text', text: formatReport(report) }, ...(await imageBlock(host, report.preview))]
}

/** Com variações: o resumo e, para cada uma, a legenda seguida da imagem. */
export async function variantsBlocks(host: Host, report: VariantsReport): Promise<ContentBlock[]> {
  const blocks: ContentBlock[] = [{ type: 'text', text: formatVariants(report) }]
  for (const result of report.results) {
    blocks.push({ type: 'text', text: formatVariant(result) })
    if (result.ok) blocks.push(...(await imageBlock(host, result.preview)))
  }
  return blocks
}

export async function outcomeBlocks(host: Host, outcome: AssetOutcome & { ok: true }): Promise<ContentBlock[]> {
  return outcome.kind === 'asset' ? reportBlocks(host, outcome.report) : variantsBlocks(host, outcome.report)
}
