// O que a lib precisa do mundo de fora. O register.ts liga isto ao `$`; os testes, a um fake.

import { joinPath } from './engine'

export type RunResult = { exitCode: number; stdout: string; stderr: string }

export type RunOptions = {
  cwd?: string
  stdin?: string
  timeoutMs?: number
  /** Entrega o terminal ao comando até ele sair (só numa sessão de terminal; o engine recusa fora dela). */
  terminal?: true
}

export type Host = {
  /** Roda um comando por argv (sem shell). Rejeita se não inicia ou estoura o timeout. */
  run(argv: readonly string[], options?: RunOptions): Promise<RunResult>
  exists(path: string): Promise<boolean>
  /** Nomes das entradas do diretório; vazio quando não existe ou não pode ser lido. */
  list(dir: string): Promise<string[]>
  /** Texto do arquivo, ou undefined quando não existe ou não pode ser lido. */
  readText(path: string): Promise<string | undefined>
  /** Conteúdo do arquivo em base64, ou undefined quando não existe ou não pode ser lido. */
  readBase64(path: string): Promise<string | undefined>
  /** Grava o texto, criando os diretórios que faltam. */
  writeText(path: string, text: string): Promise<void>
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** O argv de um script do plugin. `uv`: o caminho dele, onde o PATH não o acha. */
export function scriptArgv(pluginRoot: string, script: string, args: readonly string[], uv = 'uv'): string[] {
  return [uv, 'run', '--quiet', joinPath(pluginRoot, script), ...args]
}

/** A resposta de um script do plugin: o JSON da última linha do stdout; undefined quando não é JSON. */
export function answerOf(stdout: string): unknown {
  try {
    return JSON.parse(stdout.trim().split('\n').pop() ?? '')
  } catch {
    return undefined
  }
}
