import { createRoomKey, getRoomKey, Room, stopStream } from './room.js?v=4';
import { captureConstraints, videoProfile } from './quality.js?v=4';
import { VoicePanel } from './voice-panel.js';
import { videoStats } from './video-stats.js';
import { Markup } from './markup.js';
import { ViewModes } from './view-modes.js';

const byId = (id) => document.getElementById(id);
const ui = Object.fromEntries(Array.from(document.querySelectorAll('[id]:not(symbol)'), (element) => [element.id, element]));
const voicePanel = new VoicePanel(ui);
const markup = new Markup(ui);
const viewModes = new ViewModes(ui, markup);
const guestKey = getRoomKey(location);
const invalidLink = !guestKey && new URLSearchParams(location.hash.slice(1)).has('sala');
const canConnect = Boolean(window.Peer && window.RTCPeerConnection && window.crypto?.subtle);
const canShare = Boolean(navigator.mediaDevices?.getDisplayMedia);

let room;
let ready;
let openingCapture = false;
let notice = invalidLink ? 'O convite está incompleto. Peça o link inteiro a quem criou a sala.' : '';
let copied = false;
let copyTimer;
let stream;
let lastPeople;
let lastPresenter;
let viewerMuted = false;
let diagnosticsTimer;
let diagnosticsRequest = 0;

try {
  const saved = localStorage.getItem('telajunta-quality');
  if (Array.from(ui.quality.options).some((option) => option.value === saved)) ui.quality.value = saved;
} catch {
  // The room works when browser storage is unavailable.
}

function roomLink(key) {
  const url = new URL('./', location.href);
  url.hash = new URLSearchParams({ sala: key }).toString();
  return url.href;
}

function openRoom() {
  if (room && room.status !== 'closed') return room;
  if (!canConnect) {
    notice = window.isSecureContext
      ? 'O serviço de transmissão não está disponível neste navegador. Recarregue em um navegador atualizado.'
      : 'Abra a página por HTTPS para conectar à sala.';
    render();
    return null;
  }
  notice = '';
  let resolveReady;
  ready = new Promise((resolve) => { resolveReady = resolve; });
  const nextRoom = new Room(guestKey || createRoomKey(), !guestKey, () => {
    if (nextRoom.status !== 'connecting') resolveReady(nextRoom.status === 'active');
    if (room === nextRoom) render();
  }, (mark) => { if (room === nextRoom) markup.receive(mark); });
  room = nextRoom;
  room.setQuality(ui.quality.value);
  room.voice.setVolume(Number(ui['voice-volume'].value) / 100);
  try {
    nextRoom.connect();
  } catch {
    nextRoom.close('Não foi possível conectar ao serviço de transmissão. Tente novamente.');
  }
  render();
  return nextRoom;
}

function showScreen(nextStream, mine) {
  if (stream === nextStream) return;
  stream = nextStream;
  ui.screen.hidden = !stream;
  ui['video-surface'].hidden = !stream;
  ui.placeholder.hidden = Boolean(stream);
  ui['video-play'].hidden = true;
  ui.resolution.hidden = true;
  ui.screen.muted = mine || viewerMuted;
  ui.screen.srcObject = stream;
  if (stream) {
    ui.screen.play().catch(async (error) => {
      if (stream !== nextStream || !ui.screen.paused) return;
      if (!mine && error.name === 'NotAllowedError' && !ui.screen.muted) {
        viewerMuted = true;
        ui.screen.muted = true;
        syncSound();
        try {
          await ui.screen.play();
          return;
        } catch {
          // Some browsers also require a gesture for muted playback.
        }
      }
      if (stream === nextStream && ui.screen.paused) ui['video-play'].hidden = false;
    });
  }
}

function syncSound() {
  const watching = stream && room?.presenter && room.presenter.id !== room.id;
  const hasAudio = stream?.getAudioTracks().some((track) => track.readyState === 'live');
  ui['enable-sound'].hidden = !(watching && hasAudio && (ui.screen.muted || ui.screen.volume === 0));
  if (!watching || !hasAudio) return;
  ui['audio-status'].hidden = !ui['enable-sound'].hidden;
}

function statusText(active, connecting, presenter, hasVideo, mine) {
  if (connecting) return ['waiting', 'Conectando'];
  if (!active) return ['idle', 'Fora do ar'];
  if (!presenter) return ['idle', 'Sala aberta'];
  if (mine || hasVideo) return ['live', 'Ao vivo'];
  if (room.videoTimeout) return ['waiting', 'Vídeo indisponível'];
  if (room.videoRecovering) return ['waiting', 'Reconectando vídeo'];
  return ['waiting', 'Conectando vídeo'];
}

function renderPeople() {
  const people = room?.people ?? [];
  if (lastPeople === room?.people && lastPresenter === room?.presenter) return;
  lastPeople = room?.people;
  lastPresenter = room?.presenter;
  const count = ui['people-count'];
  count.textContent = people.length;
  count.setAttribute('aria-label', `${people.length} ${people.length === 1 ? 'participante' : 'participantes'}`);
  ui['people-empty'].hidden = people.length > 0;
  ui.people.replaceChildren(...people.map(({ id, name, mic }) => {
    const entry = document.createElement('li');
    entry.className = 'person';
    entry.innerHTML = '<span class="avatar"><svg class="icon" aria-hidden="true"><use href="#i-person"/></svg></span><span class="person-name"></span><span class="person-state"></span>';
    entry.querySelector('.person-name').textContent = id === room.id ? `${name} · Você` : name;
    entry.querySelector('.person-state').textContent = room.presenter?.id === id ? 'Apresentando' : '';
    if (mic) {
      const icon = document.createElement('span');
      icon.className = 'person-mic';
      icon.dataset.mic = id;
      icon.setAttribute('role', 'img');
      icon.setAttribute('aria-label', 'Microfone ligado');
      icon.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-mic"/></svg>';
      entry.append(icon);
    }
    return entry;
  }));
}

function renderTurn(active, mine) {
  const requested = active && room.turnRequests.includes(room.id);
  const myOffer = active && room.turnOffer === room.id;
  const showRequest = active && room.voiceEnabled && canShare && !mine && (room.presenter || requested);
  const next = active && room.people.find(({ id }) => id === room.turnRequests[0]);
  const offered = active && room.people.find(({ id }) => id === room.turnOffer);
  ui['request-turn'].hidden = !showRequest;
  ui['request-turn'].textContent = requested ? (myOffer ? 'Liberar minha vez' : 'Sair da fila') : 'Pedir a vez';
  ui['pass-turn'].hidden = !mine || !next || Boolean(offered);
  if (next) ui['pass-turn'].textContent = `Passar para ${next.name}`;

  let message = '';
  if (myOffer) message = 'É sua vez. Clique em Compartilhar agora e escolha a tela.';
  else if (offered) message = `A vez está reservada para ${offered.name}.`;
  else if (requested) message = `Sua posição na fila é ${room.turnRequests.indexOf(room.id) + 1}.`;
  ui['turn-status'].hidden = !message;
  if (ui['turn-status'].textContent !== message) ui['turn-status'].textContent = message;
}

function writeDiagnostics({ fps, rtt, relay } = {}) {
  ui['network-fps'].textContent = fps == null ? '—' : `${fps} fps`;
  ui['network-rtt'].textContent = rtt == null ? '—' : `${rtt} ms`;
  ui['network-type'].textContent = relay == null ? '—' : relay ? 'Por retransmissor' : 'Direta';
}

async function refreshDiagnostics() {
  if (!room?.presenter || !ui['connection-details'].open) return;
  const target = room;
  const token = target.presenter.token;
  const request = ++diagnosticsRequest;
  const summary = await videoStats(target);
  if (room === target && target.presenter?.token === token && request === diagnosticsRequest) writeDiagnostics(summary);
}

function render() {
  const active = room?.status === 'active';
  const connecting = room?.status === 'connecting';
  const presenter = room?.presenter;
  const mine = Boolean(presenter && presenter.id === room.id);
  const hasOtherPresenter = Boolean(presenter && !mine);
  const myOffer = active && room.turnOffer === room.id;
  const anotherTurn = active && !room.canTakeScreen() && !mine;
  const pending = Boolean(room?.capture && !mine);
  const media = room?.stream;
  const hasVideo = media?.getVideoTracks().some((track) => track.readyState === 'live') ?? false;
  const hasAudio = media?.getAudioTracks().some((track) => track.readyState === 'live') ?? false;
  const availableLink = guestKey || (active ? room.key : null);
  const [state, text] = statusText(active, connecting, presenter, hasVideo, mine);

  ui['live-state'].dataset.state = state;
  ui['live-label'].textContent = text;
  ui.share.hidden = invalidLink || Boolean(guestKey && !active);
  ui.share.disabled = !mine && (openingCapture || pending || anotherTurn || !canShare);
  if (hasOtherPresenter && !myOffer && active && room.voiceEnabled && canShare) ui.share.hidden = true;
  ui.share.toggleAttribute('data-stop', mine);
  ui['share-icon'].setAttribute('href', mine ? '#i-stop' : '#i-share');
  ui['share-label'].textContent = mine ? 'Parar transmissão'
    : openingCapture || pending ? 'Preparando…'
      : myOffer ? 'Compartilhar agora'
        : active && room.turnOffer ? 'Vez reservada'
          : hasOtherPresenter ? 'Alguém está apresentando' : 'Iniciar transmissão';
  ui.join.hidden = !guestKey || active;
  ui.join.disabled = connecting;
  ui.join.textContent = connecting ? 'Entrando…' : room?.status === 'closed' ? 'Tentar entrar novamente' : 'Entrar na sala';
  ui['retry-video'].hidden = !hasOtherPresenter || hasVideo || !room.videoTimeout;
  ui['quality-option'].hidden = !canShare || ui.share.hidden || (hasOtherPresenter && !myOffer);
  ui.quality.disabled = openingCapture;
  ui['audio-option'].hidden = !canShare || ui.share.hidden || (Boolean(presenter) && !myOffer);
  ui['audio-status'].hidden = !hasVideo;
  ui['audio-icon'].setAttribute('href', hasAudio ? '#i-sound' : '#i-mute');
  const audioScope = mine && hasAudio ? media.getVideoTracks()[0]?.getSettings().displaySurface : null;
  const outgoingAudio = audioScope === 'window' ? 'Áudio do aplicativo' : audioScope === 'browser' ? 'Áudio da aba' : 'Áudio do sistema';
  ui['audio-label'].textContent = hasAudio ? (mine ? outgoingAudio : 'Áudio disponível') : 'Sem áudio da tela';
  ui['empty-title'].textContent = hasOtherPresenter ? (room.videoTimeout ? 'Não foi possível abrir o vídeo' : room.videoRecovering ? 'Reconectando à transmissão…' : 'Conectando à transmissão…')
    : connecting ? 'Conectando à sala…'
      : guestKey && !active ? 'Você recebeu um convite'
        : active ? 'Aguardando alguém compartilhar'
          : 'Sua tela aparece aqui';
  ui['empty-caption'].textContent = hasOtherPresenter ? (room.videoTimeout ? 'Tente reconectar o vídeo. Se continuar, experimente outra rede.' : 'Em instantes a tela aparece aqui.')
    : guestKey && !active ? 'Entre na sala para assistir ou apresentar.'
      : active ? 'Qualquer pessoa na sala pode iniciar a transmissão.'
        : 'Escolha uma tela, janela ou aba ao iniciar.';
  ui['invite-caption'].textContent = availableLink ? 'Envie este link para convidar mais pessoas.' : 'Envie o link para seus amigos entrarem na mesma sala.';
  const invite = availableLink ? roomLink(availableLink) : '';
  if (ui.invite.value !== invite) ui.invite.value = invite;
  ui.copy.disabled = (connecting && !guestKey) || invalidLink;
  ui['copy-icon'].setAttribute('href', copied && availableLink ? '#i-check' : availableLink ? '#i-copy' : '#i-link');
  ui['copy-label'].textContent = copied && availableLink ? 'Link copiado' : availableLink ? 'Copiar convite' : connecting ? 'Criando sala…' : 'Criar link da sala';
  ui.exit.hidden = !active && !connecting;
  ui['exit-label'].textContent = connecting ? 'Cancelar' : guestKey ? 'Sair da sala' : 'Encerrar sala';
  ui['connection-details'].hidden = !presenter;
  if (!presenter) {
    ui['connection-details'].open = false;
    writeDiagnostics();
  }

  const message = notice || room?.notice || (!canShare && !ui.share.hidden ? 'Para apresentar, abra a sala no Chrome ou Edge em um computador. Você pode assistir neste dispositivo.' : '');
  ui.notice.hidden = !message;
  ui.notice.textContent = message;
  renderTurn(active, mine);
  renderPeople();
  voicePanel.render(room);
  showScreen(hasVideo ? media : null, mine);
  markup.sync(room, hasVideo);
  viewModes.sync(active, hasOtherPresenter && hasVideo);
  syncSound();
}

async function startScreen() {
  if (!canShare || !canConnect) {
    openRoom();
    return;
  }
  notice = '';
  openingCapture = true;
  render();
  let capture;
  try {
    const profile = videoProfile(ui.quality.value);
    const wantsAudio = ui['capture-audio'].checked;
    // The browser only opens the capture picker during a direct user gesture.
    const request = navigator.mediaDevices.getDisplayMedia({
      video: captureConstraints(profile),
      audio: wantsAudio ? { restrictOwnAudio: true } : false,
      selfBrowserSurface: 'exclude',
      systemAudio: wantsAudio ? 'include' : 'exclude',
      windowAudio: wantsAudio ? 'window' : 'exclude',
      surfaceSwitching: 'include',
    });
    const target = openRoom();
    const roomIsReady = ready;
    capture = await request;
    const surface = capture.getVideoTracks()[0]?.getSettings().displaySurface;
    for (const track of capture.getAudioTracks()) {
      // Chromium can fall back to "System Audio" for a window. Forward only its application loopback track.
      const isolatedWindow = surface === 'window' && track.label === 'Application Audio';
      if (wantsAudio && (isolatedWindow || surface === 'browser' || surface === 'monitor')) continue;
      track.stop();
      capture.removeTrack(track);
    }
    if (!target || !await roomIsReady || room !== target || target.status !== 'active') {
      stopStream(capture);
      return;
    }
    if (!target.start(capture, profile)) {
      notice = 'A tela escolhida já foi fechada ou alguém começou a apresentar. Tente novamente.';
    } else if (wantsAudio && surface === 'window' && !capture.getAudioTracks().length) {
      notice = 'A janela está sem som. Se o seletor oferecer áudio do aplicativo, ative essa opção ao compartilhar. Para um site, você pode compartilhar a aba com som.';
    }
  } catch (error) {
    stopStream(capture);
    notice = error.name === 'NotAllowedError' || error.name === 'AbortError'
      ? 'Seleção cancelada. Inicie novamente quando quiser compartilhar.'
      : 'Não foi possível capturar essa tela. Tente escolher outra janela ou aba.';
  } finally {
    openingCapture = false;
    render();
  }
}

async function copyInvite() {
  notice = '';
  if (!ui.invite.value) {
    openRoom();
    return;
  }
  try {
    await navigator.clipboard.writeText(ui.invite.value);
    copied = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copied = false; render(); }, 2400);
  } catch {
    ui.invite.select();
    notice = 'Link selecionado. Use o comando de copiar do seu dispositivo.';
  }
  render();
}

if (guestKey) {
  ui['page-title'].textContent = 'Sala de transmissão';
  ui['page-caption'].textContent = 'Assista com seus amigos ou compartilhe a sua tela.';
}
document.title = guestKey ? 'Sala de transmissão — TelaJunta' : document.title;

ui.share.addEventListener('click', () => {
  if (room?.presenter && room.presenter.id === room.id) {
    notice = '';
    room.stop();
  } else {
    startScreen();
  }
});
ui.join.addEventListener('click', () => openRoom());
ui.copy.addEventListener('click', copyInvite);
ui.exit.addEventListener('click', () => {
  notice = '';
  copied = false;
  room?.close();
});
ui['retry-video'].addEventListener('click', () => room?.retryVideo());
ui['request-turn'].addEventListener('click', () => {
  if (room?.status === 'active') room.sendCommand({ type: room.turnRequests.includes(room.id) ? 'cancel-turn' : 'request-turn' });
});
ui['pass-turn'].addEventListener('click', () => room?.sendCommand({ type: 'pass-turn' }));
ui['connection-details'].addEventListener('toggle', () => {
  clearInterval(diagnosticsTimer);
  if (ui['connection-details'].open) {
    refreshDiagnostics();
    diagnosticsTimer = setInterval(refreshDiagnostics, 2000);
  }
});
ui.quality.addEventListener('change', () => {
  room?.setQuality(ui.quality.value);
  try {
    localStorage.setItem('telajunta-quality', ui.quality.value);
  } catch {
    // The selection still applies to the current page.
  }
});
ui['video-play'].addEventListener('click', async () => {
  try {
    await ui.screen.play();
  } catch {
    notice = 'Não foi possível reproduzir o vídeo. Tente reconectar.';
    render();
  }
});
ui.screen.addEventListener('playing', () => { ui['video-play'].hidden = true; });
ui.screen.addEventListener('resize', () => {
  const { videoWidth: width, videoHeight: height } = ui.screen;
  ui.resolution.hidden = !stream || !width || !height;
  if (!ui.resolution.hidden) ui.resolution.textContent = `${width} × ${height}`;
});
ui.screen.addEventListener('volumechange', () => {
  if (stream && room?.presenter && room.presenter.id !== room.id) viewerMuted = ui.screen.muted;
  syncSound();
});
ui['enable-sound'].addEventListener('click', () => {
  viewerMuted = false;
  ui.screen.muted = false;
  if (ui.screen.volume === 0) ui.screen.volume = 1;
  ui.screen.play().catch(() => { ui['video-play'].hidden = false; });
});
ui.help.addEventListener('click', () => byId('help-dialog').showModal());
ui['home-link'].addEventListener('click', (event) => {
  if (!guestKey && !invalidLink) event.preventDefault();
});
window.addEventListener('pagehide', () => room?.close());
render();
