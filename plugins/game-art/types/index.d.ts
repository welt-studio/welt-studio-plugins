// Contrato de estado da sessão do game-art.

/** Nomes dos assets sendo gerados em segundo plano nesta sessão (um por job, repetidos se houver). */
export type GameArtJobs = string[]

/** Uma gravação de um run no projeto. */
export type GameArtSaved = { path: string; width: number; height: number; variant: 'a' | 'b' | 'c' }

/** Um run na galeria do painel. */
export type GameArtGalleryEntry = {
  name: string
  kind: 'sprite' | 'icon' | 'ui' | 'texture' | 'background' | 'concept'
  runDir: string
  /** O id do run, `YYYYMMDD-HHMMSS`: ordena e diz quando. */
  id: string
  /** Quantos quadros, numa animação; ausente numa imagem parada. */
  frames?: number
  saved: GameArtSaved[]
  /** Variações processadas no run, que dá para abrir e gravar. */
  choices: ('a' | 'b' | 'c')[]
}

/** O item em destaque no painel: um asset gravado (com `path`) ou as variações pendentes de um run (sem). */
export type GameArtSelection = { runDir: string; path?: string }

/** O visualizador de imagens aberto ao lado do Claude Code. */
export type GameArtViewer = {
  /** A pasta por onde ele e o mod trocam arquivos. */
  dir: string
  /** O último show.json entregue. */
  sent: string
  /** O número da última escolha já atendida. */
  seq: number
  /** Quando foi pedido, em ms, e se ele já apareceu. */
  startedAt: number
  isUp: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'game-art': {
      jobs: GameArtJobs
      /** A raiz do projeto de jogo da sessão; '' antes do session.start. */
      root: string
      gallery: GameArtGalleryEntry[]
      selected: GameArtSelection | null
      /** O arquivo cujo "unchoose" espera confirmação no painel; null quando nenhum. */
      confirming: string | null
      /** A resposta do último /game-art que desenha a galeria na conversa (o painel não foi posto); '' quando nenhuma. */
      inline: string
      /** Quantas respostas do /game-art desenharam a galeria na conversa nesta sessão; numera a próxima. */
      inlineReplies: number
      /** Sobe quando as imagens do painel são feitas: o painel relê os arquivos. */
      pictures: number
      /** Por que uma imagem do painel não saiu, pelo caminho do SVG dela. */
      pictureErrors: Record<string, string>
      /** O tipo que o painel mostra; 'all' para todos. */
      filter: string
      /** Se a grade mostra todos os assets, e não só os primeiros. */
      isExpanded: boolean
      viewer: GameArtViewer | null
    }
  }
}
