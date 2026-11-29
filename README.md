# TelaJunta

Sala de compartilhamento de tela para até seis pessoas. Qualquer participante pode apresentar, uma tela por vez. É só abrir o site no navegador, sem criar conta.

## Como usar

1. Clique em **Criar link da sala** e envie o convite aos seus amigos.
2. Para apresentar, abra a sala no computador, clique em **Iniciar transmissão** e escolha a tela, janela ou aba.
3. Seus amigos abrem o convite e clicam em **Entrar na sala**. Durante a transmissão, podem clicar em **Pedir a vez**. Quem apresenta pode passar a vez para a primeira pessoa na fila, que tem um minuto para escolher a própria tela. A apresentação atual continua até a próxima começar.

Em **Voz da sala**, cada pessoa pode ligar o microfone ou só ouvir. O volume da conversa é separado do som do vídeo. O microfone permanece ligado durante a troca de apresentador. Se o navegador bloquear a reprodução da conversa, clique em **Ativar som da conversa**.

Quem apresenta pode clicar em **Liberar anotações**. Todos na sala podem usar **Ponteiro** ou **Desenhar** sobre o vídeo. As marcações somem em poucos segundos e são limpas ao bloquear as anotações ou trocar de apresentador.

O **Modo foco** amplia a transmissão e mantém os controles de voz e a lista de participantes em um painel compacto. O **Mini-player** abre uma janela flutuante de vídeo em navegadores compatíveis. Nos demais, o vídeo fica em um canto da própria página.

A aba de quem criou a sala precisa ficar aberta. Para enviar som, deixe **Compartilhar áudio** marcado e habilite o áudio no seletor do navegador. Ao escolher **Janela**, o TelaJunta só encaminha o áudio que o navegador identifica como do aplicativo. Se o seletor só oferecer o som do sistema, a janela será transmitida sem áudio. Ao compartilhar um site, escolha a **aba** para isolar o som dela. Escolher **Tela inteira** permite compartilhar o som do sistema. Celulares com navegador compatível podem assistir.

Em **Qualidade**, a opção **Automática** prioriza até 1080p a 30 fps em salas de qualquer tamanho. **Fluidez** permite até 60 fps, **Nitidez** permite até 1440p e **Economia** limita a captura a 540p. É possível trocar durante a transmissão. A resolução original da tela e a conexão de cada participante influenciam a resolução efetiva, mostrada acima do vídeo.

Quem tem o convite pode entrar. O site não tem cadastro, gravação nem lista pública de salas. O vídeo e o áudio são enviados diretamente por WebRTC. A sinalização usa o PeerJS Cloud, e a conexão depende da disponibilidade do serviço, das redes dos participantes e da velocidade de envio de quem apresenta. O **Diagnóstico do vídeo** mostra os dados de conexão que o navegador consegue medir.

## Publicação

O GitHub Pages serve o conteúdo de `docs/` da branch `main`. Em um fork público, em **Settings → Pages**, selecione **Deploy from a branch**, `main` e `/docs`. O app usa caminhos relativos e funciona em um subdiretório do GitHub Pages.

Para testar localmente no diretório do repositório, rode `python -m http.server 4173 --directory docs` e abra `http://localhost:4173`. O compartilhamento exige HTTPS ou localhost.

O cliente PeerJS incluído em `docs/vendor/` é licenciado sob MIT. A licença acompanha o arquivo.
