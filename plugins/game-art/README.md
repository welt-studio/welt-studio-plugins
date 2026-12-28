# game-art

Gera assets de jogo pelo gerador de imagens do Codex CLI e os salva prontos no projeto Godot, Unity ou Unreal. Plataforma: Linux e WSL (Windows nativo está no roadmap).

## Tools

| Tool | O que faz |
| --- | --- |
| `generate_asset` | Gera um asset parado ou animado (ou até 3 variações), limpa e grava no projeto. Devolve o caminho, o tamanho, avisos de qualidade e um preview que o Claude vê. |
| `keep_variant` | Grava no projeto a variação escolhida de um run com várias. |
| `init_style` | Cria o guia de estilo do projeto (`.game-art/style.json`). |

## Painel `/game-art`

O painel abre sozinho só depois de cada geração e gravação, quando há imagem nova para conferir. Aberto assim, ele só se encaixa como barra lateral num terminal largo, a partir de 144 colunas. Variações pendentes de outra sessão esperam o `/game-art`. O comando `/game-art` abre um painel com os assets do projeto, lidos dos runs em `.game-art/runs/`. O painel sobrevive entre sessões.

- **Sem painel lateral:** onde o painel não pode ser posto, como na extensão do VS Code, o `/game-art` diz o motivo e desenha a galeria na própria resposta, na conversa, com os mesmos botões e miniaturas. Só a resposta mais recente fica viva; as anteriores voltam a ser texto. O painel continua aberto à espera e aparece quando uma superfície que põe painéis se conectar.
- **Layout fora do terminal** (VS Code, desktop): a imagem selecionada em destaque e, abaixo, a grade de miniaturas. Mostra as 12 primeiras; **show all** mostra o resto.
- **Layout no terminal:** lista à esquerda e detalhe do item selecionado à direita. Abaixo de 140 colunas, o detalhe fica em cima, na largura toda, e a lista embaixo: no terminal, coluna é resolução.
- **Filtro:** com mais de um tipo de asset, um seletor mostra só um deles.
- Sem seleção, o destaque é a primeira escolha pendente ou o asset mais novo.
- **Variações pendentes:** aparecem primeiro, lado a lado e com miniatura. **save x** grava a escolhida no projeto, o mesmo que o `keep_variant` faz. **open** abre em tamanho real.
- **Opções:** o detalhe de um run com variações mostra todas lado a lado. A gravada no projeto aparece como **chosen**; as outras, com **save**, que grava como outro arquivo (`nome-2.png`) sem substituir. Todas têm **open**.
- **Unchoose:** cada **chosen** mostra o arquivo que virou e tem **unchoose**, para desfazer um save feito sem querer.
  - O primeiro clique pergunta; só o **confirm** apaga.
  - Ele apaga do projeto o PNG e o arquivo que a engine criou ao lado: `.import` no Godot, `.meta` no Unity.
  - A variação volta a ser opção.
  - Só apaga arquivos que aquele run gravou.
- **Assets gravados:** vêm agrupados por tipo, do mais novo para o mais antigo. Clicar no nome mostra a miniatura no topo do painel, com **open** para o tamanho real:
  - aba do VS Code; se o comando `code` falhar, o visualizador do sistema;
  - visualizador do Windows, pelo WSL;
  - `xdg-open`, no Linux.
- **Arquivo movido ou apagado:** o **open** avisa e relê o disco, em vez de tentar abrir.
- **Atualização:** o painel se atualiza sozinho a cada geração e gravação; **refresh** relê o disco.

- **view the real image** (no terminal): mostra a imagem de verdade, em sixel (Windows Terminal 1.22+, WezTerm, foot) ou no protocolo do kitty, o que o terminal responder; sem nenhum dos dois, mostra células.
  - **No Windows Terminal com WSL**, abre numa divisão ao lado do Claude Code e acompanha o que o painel destaca. Nela, **a**, **b** ou **c** salva a opção no projeto e **q** fecha. Enquanto ela está aberta, o painel esconde as miniaturas. Fecha sozinha quando o Claude Code termina.
  - **Nos outros terminais**, ocupa a tela até uma tecla, e a conversa pausa.
- **No kitty e no Ghostty**, é o PNG real (elemento `Image`, protocolo gráfico do kitty).
- **Nos outros terminais**, são células coloridas com 4 subpixels cada (`▘▞▙`…) e as duas cores que melhor os representam, na altura que o painel tiver: com a letra do terminal menor, a imagem ganha detalhe. Arte pequena mantém os pixels quadrados. Isso funciona em qualquer terminal, o do Windows incluído.
- **Na extensão do VS Code e no desktop**, é a imagem real em WebP, com até 960 px, dentro de um SVG. O `scripts/panel_images.py` a prepara em segundo plano, também para runs de versões anteriores. O arquivo gravado no projeto continua PNG.
- **Pixel art** vai sem perda quando cabe no limite do SVG.
- **Terminal em 256 cores:** é o caso do WSL no Windows Terminal, que não anuncia true color. Nesse modo, marrons e tons de pele saem trocados; o painel avisa e o **open** mostra a cor real. Para cores exatas, é opcional: `export COLORTERM=truecolor` no `~/.bashrc`.

## Animações

Com `animation`, o `generate_asset` gera uma animação em laço (parado, andar, atacar) e grava uma **spritesheet PNG transparente**: Godot, Unity e Unreal não importam GIF como animação.

- **Pedido:** `animation: {}` usa 8 quadros de 120 ms. Dá para pedir de 2 a 16 quadros (`frames`) e de 20 a 2000 ms cada (`frameMs`). Vale para todos os tipos, menos `texture`.
- **Tamanho:** `width` e `height` são de cada quadro, não da folha.
- **Qualidade cheia:** `refine: true` faz uma segunda geração. O GIF define o movimento, os quadros viram uma grade, e o Codex a redesenha em PNG: cores completas e borda suave, no lugar das 256 cores e da borda serrilhada do GIF.
  - Custa uma geração a mais e cerca do dobro do tempo. A resolução de cada quadro não muda: perto de 440 px com 8 quadros e 312 px com 16.
  - Se o redesenho não sair, vier esticado ou tirar o personagem do lugar, ficam os quadros do GIF, com o motivo no aviso.
  - Não vale para pixel art, que sairia da grade de pixels.
- **Personagem igual:** a arte pronta do personagem, parada e na melhor qualidade, vai em `references`, com um movimento simples no pedido. Com `refine` ela é obrigatória (até 4 imagens): vai para o Codex junto com a tira de quadros, como a arte que cada quadro deve ter. Sem uma ainda, o Claude gera primeiro o asset parado.
- **Folha:** células iguais, numa linha só quando cabe em 4096 px. O recorte da borda e a escala são os mesmos em todos os quadros, para o personagem não pular.
- **Relatório:** diz quadros, colunas, linhas e fps, e como montar a animação na engine.
- **No painel:** fora do terminal a animação toca no destaque. **play** abre o GIF da primeira passada em qualquer superfície; **open** abre a folha.

O GIF vem da ferramenta de imagem do Codex, com o recurso experimental `image_generation_animation`, que o plugin liga só nessas chamadas. Testado no Codex 0.180.0.

## O que cada geração faz

1. **Acha o projeto** subindo a partir do diretório da sessão:
   - `project.godot` é Godot;
   - `Assets/` com `ProjectSettings/ProjectVersion.txt` é Unity;
   - `*.uproject` é Unreal.
2. **Aplica o guia de estilo**, se houver: estilo, pixel art, referências e tamanho por tipo. O que vem na chamada vence campo a campo.
3. **Gera a imagem** com `codex exec --ephemeral`, usando a ferramenta de imagem embutida do Codex (login do ChatGPT, sem API key). A geração acontece num run em `.game-art/runs/<nome>/<data-hora>/`.
   - Não fica rollout da sessão do Codex.
   - A cópia que o Codex guarda em `~/.codex/generated_images` é apagada.
   - Variações rodam no máximo 2 ao mesmo tempo.
4. **Limpa a imagem** com `scripts/process_image.py`, via `uv`, com o Pillow numa venv isolada:
   - recorta o fundo magenta da pixel art;
   - apara a borda vazia;
   - funde as bordas das texturas para repetirem;
   - encaixa no tamanho pedido (nearest em pixel art);
   - arredonda texturas para potência de 2.

   Também avisa sem bloquear quando:
   - o fundo não foi recortado;
   - o tom do chroma vazou para a arte;
   - a transparência pedida não veio.
5. **Grava o PNG** em `<pasta de arte da engine>/<tipo>/<nome>.png`, sem nunca sobrescrever: o nome ganha `-2`, `-3`... Com variações, nada entra no projeto até o `keep_variant`.
6. **Opcionais:**
   - `open: true` abre o PNG na hora, do mesmo jeito que o painel abre. Só quando você pede; o normal é escolher no painel.
   - `background: true` responde na hora. Ao terminar, o resultado entra como mensagem do plugin e abre um turno assim que a sessão estiver ociosa, para o Claude seguir sem esperar você. Há também notificação, e a status line mostra quantas gerações ainda rodam.

| Engine | Pasta de arte | Depois |
| --- | --- | --- |
| Godot | `assets/` | o editor cria o `.import` |
| Unity | `Assets/Art/` | o editor cria o `.meta` |
| Unreal | `SourceArt/` | importar pelo Content Browser |
| nenhuma | `art/` (no diretório da sessão) | — |

| Tipo | Subpasta | Fundo padrão | Pós-processamento |
| --- | --- | --- | --- |
| `sprite` | `sprites` | transparente | apara a borda |
| `icon` | `icons` | transparente | apara a borda |
| `ui` | `ui` | transparente | apara a borda |
| `texture` | `textures` | opaco | emenda seamless; potência de 2 sem tamanho pedido |
| `background` | `backgrounds` | opaco | — |
| `concept` | `concepts` | opaco | — |

## Pasta de trabalho `.game-art/`

```
.game-art/
  style.json   guia de estilo (versionado)
  .gitignore   ignora runs/ e concepts/
  .gdignore    o Godot não importa nada daqui
  runs/<nome>/<data-hora>/   run.json, prompt.txt, raw-a.png (numa animação: raw-a.gif, moving-a.webp, still-a.png e, com refine, motion-a.png e redrawn-a.png), codex-a.jsonl, preview-a.png, panel-a.svg, cover-a.svg, pixels-a.json, saved.json (e final-x.png com variações)
```

O Unity e o Unreal também não importam a pasta, porque ela fica fora de `Assets/` e de `Content/`.

Exemplo de `style.json`:

```json
{
  "style": "16-bit pixel art, 1px dark outline, muted earthy palette",
  "pixelArt": true,
  "references": ["art/seeds/hero.png"],
  "sizes": { "sprite": [64, 64], "icon": [32, 32] }
}
```

Campo desconhecido ou valor inválido é erro com o motivo, nunca ignorado. São no máximo 5 referências, o limite da ferramenta de imagem do Codex. Elas contam muito: uma referência de cor forte puxa a paleta de tudo que for gerado com ela.

## Instalação

Num terminal, no prompt do Claude Code:

```
/plugin install game-art --marketplace welt-studio/welt-studio-plugins
```

Na ordem, o que aparece:

1. `Add marketplace?` (`github:welt-studio/welt-studio-plugins`): responda `y`. Não aparece se o marketplace já foi adicionado.
2. Os detalhes do plugin, com o escopo de usuário primeiro: Enter.
3. A tela das opções (`codexModel`, `generationTimeoutMs`).
4. `Installed game-art. Plugin is now active.` Os hooks já rodam nessa sessão, sem reload, e no escopo de usuário em toda sessão nova.

O comando é de terminal: a aba Code do app desktop responde que ele não está disponível. Instalado pelo terminal no escopo de usuário, o mod carrega lá também.

## Requisitos

- Codex CLI logado: `codex login status`.
- [uv](https://docs.astral.sh/uv/).

## Configuração

- `codexModel`: modelo passado a `codex exec -m`. Vazio usa o do `~/.codex/config.toml`.
- `generationTimeoutMs`: tempo máximo de uma geração. O padrão é 300000 e o teto é 600000.

## Limitações conhecidas

- **Geração em background e reload.** Uma geração em background não sobrevive a um reload do mod no meio dela, o que só acontece durante o desenvolvimento com hot reload. No carregamento seguinte, o mod avisa na conversa quais jobs pararam, para gerar de novo.

## Desenvolvimento

```bash
claude plugin validate <pasta do mod>
claude plugin test <pasta do mod>          # hooks e lib (TypeScript)
uv run scripts/test_process_image.py       # script de pixels (unittest), na pasta do mod
uv run scripts/test_process_animation.py   # spritesheet das animações (unittest), na pasta do mod
uv run scripts/test_panel_images.py        # imagens do painel (unittest), na pasta do mod
uv run scripts/test_view_images.py         # visualizador no terminal (unittest), na pasta do mod
```
