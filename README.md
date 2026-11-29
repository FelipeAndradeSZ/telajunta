# TelaJunta

Sala de compartilhamento de tela para até seis pessoas. Qualquer participante pode apresentar, uma tela por vez. É só abrir o site no navegador, sem criar conta.

## Como usar

1. Clique em **Criar link da sala** e envie o convite aos seus amigos.
2. Para apresentar, abra a sala no computador, clique em **Iniciar transmissão** e escolha a tela, janela ou aba.
3. Seus amigos abrem o convite e clicam em **Entrar na sala**. Ao clicar em **Parar transmissão**, você libera a vez para outra pessoa.

A aba de quem criou a sala precisa ficar aberta. Para enviar o áudio, deixe **Pedir áudio** marcado e, quando o seletor oferecer essa opção, habilite-a também. Compartilhar uma aba no Chrome ou Edge costuma ser a opção mais compatível. Celulares com navegador compatível podem assistir.

Quem tem o convite pode entrar. O site não tem cadastro, gravação nem lista pública de salas. O vídeo e o áudio são enviados por WebRTC, com conexão direta quando possível. A sinalização usa o PeerJS Cloud, e a conexão depende da disponibilidade do serviço, das redes dos participantes e da velocidade de envio de quem apresenta.

## Publicação

O GitHub Pages serve o conteúdo de `docs/` da branch `main`. Em um fork público, em **Settings → Pages**, selecione **Deploy from a branch**, `main` e `/docs`. O app usa caminhos relativos e funciona em um subdiretório do GitHub Pages.

Para testar localmente no diretório do repositório, rode `python -m http.server 4173 --directory docs` e abra `http://localhost:4173`. O compartilhamento exige HTTPS ou localhost.

O cliente PeerJS incluído em `docs/vendor/` é licenciado sob MIT. A licença acompanha o arquivo.
