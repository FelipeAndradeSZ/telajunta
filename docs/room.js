import { captureConstraints, limitSender, videoProfile } from './quality.js?v=4';
import { Voice } from './voice.js';

const protocol = 'telajunta-1';
const maxPeople = 6;
const connectionTimeout = 16000;
const videoWait = 7000;
const turnWait = 60000;
const marksPerSecond = 32;
const peerOptions = {
  config: { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] },
};
const roomKeyPattern = /^[a-f0-9]{32}\.[a-f0-9]{32}$/;
const tokenPattern = /^[a-f0-9]{32}$/;
const encoder = new TextEncoder();

function randomToken() {
  return hex(crypto.getRandomValues(new Uint8Array(16)));
}

function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function validPoint(x, y) {
  return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= 1 && y <= 1;
}

export function createRoomKey() {
  return `${randomToken()}.${randomToken()}`;
}

export function getRoomKey(location) {
  const key = new URLSearchParams(location.hash.slice(1)).get('sala');
  return roomKeyPattern.test(key ?? '') ? key : null;
}

export function stopStream(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}

export class Room {
  constructor(key, owner, onChange, onMark) {
    const [id, secret] = key.split('.');
    this.key = key;
    this.roomId = `telajunta-${id}`;
    this.authKey = crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    this.owner = owner;
    this.onChange = onChange;
    this.onMark = onMark;
    this.members = new Map();
    this.pendingControls = new Set();
    this.outgoing = new Map();
    this.incoming = new Set();
    this.people = [];
    this.presenter = null;
    this.turnRequests = [];
    this.turnOffer = null;
    this.status = 'connecting';
    this.nextGuest = 1;
    this.notice = '';
    this.quality = 'auto';
    this.videoAttempts = 0;
    this.voice = new Voice(this, protocol);
  }

  connect() {
    this.peer = this.owner ? new Peer(this.roomId, peerOptions) : new Peer(peerOptions);
    this.connectTimer = setTimeout(() => this.close(this.owner
      ? 'Não foi possível abrir a sala. Tente novamente.'
      : 'A sala demorou para responder. Confira se o anfitrião ainda está na sala. Se estiver, tente entrar por outra rede.'), connectionTimeout);
    this.peer.on('open', (id) => {
      if (this.status === 'closed') return;
      this.id = id;
      this.reconnectAttempts = 0;
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      if (this.status === 'active') {
        if (this.presenter?.id === this.id) this.callViewers();
        if (this.voiceEnabled) this.voice.sync();
        this.setNotice('');
      } else if (this.owner) {
        this.members.set(id, { id, name: 'Anfitrião', voice: true, mic: null });
        this.publishState();
      } else {
        this.joinOwner();
      }
    });
    this.peer.on('connection', (connection) => {
      if (this.owner && connection.metadata === protocol) this.acceptMember(connection);
      else connection.close();
    });
    this.peer.on('call', (call) => {
      if (!this.voice.accept(call)) this.acceptCall(call);
    });
    this.peer.on('disconnected', () => this.reconnect());
    this.peer.on('error', (error) => this.peerError(error));
    this.peer.on('close', () => this.close('A conexão da sala foi encerrada.'));
  }

  peerError(error) {
    if (this.status === 'closed') return;
    if (error.type === 'peer-unavailable') {
      if (this.status === 'connecting' && !this.owner) this.close('Sala indisponível. Confira se quem criou a sala ainda está com a página aberta.');
      return;
    }
    if (this.status === 'active' && ['network', 'socket-error', 'socket-closed', 'disconnected'].includes(error.type)) {
      this.reconnect();
      return;
    }
    this.close('Não foi possível conectar ao serviço de transmissão. Tente novamente.');
  }

  reconnect() {
    if (this.status !== 'active' || this.reconnectTimer) return;
    this.setNotice('Reconectando ao serviço da sala.');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.peer?.destroyed && this.peer?.disconnected && this.status === 'active') {
        this.reconnectAttempts = (this.reconnectAttempts ?? 0) + 1;
        this.peer.reconnect();
        this.reconnect();
      }
    }, Math.min(1000 * (2 ** (this.reconnectAttempts ?? 0)), 12000));
  }

  async proof(role, guest, nonce) {
    const bytes = await crypto.subtle.sign('HMAC', await this.authKey, encoder.encode(`${role}:${this.roomId}:${guest}:${nonce}`));
    return hex(new Uint8Array(bytes));
  }

  acceptMember(connection) {
    if (this.pendingControls.size >= maxPeople * 2 || this.members.has(connection.peer)) {
      connection.close();
      return;
    }
    this.pendingControls.add(connection);
    const nonce = randomToken();
    const timer = setTimeout(() => connection.close(), connectionTimeout);
    const cleanup = () => {
      clearTimeout(timer);
      this.pendingControls.delete(connection);
      if (this.status !== 'closed' && this.members.get(connection.peer)?.connection === connection) {
        this.members.delete(connection.peer);
        this.removeTurn(connection.peer);
        if (this.presenter?.id === connection.peer) {
          this.presenter = null;
          this.markSession = null;
        }
        if (!this.presenter && !this.turnOffer) this.offerNextTurn();
        this.publishState();
      }
    };
    connection.on('close', cleanup);
    connection.on('error', () => { cleanup(); connection.close(); });
    connection.on('open', async () => {
      const proof = await this.proof('host', connection.peer, nonce);
      if (connection.open) connection.send({ type: 'hello', nonce, proof });
    });
    connection.on('data', async (message) => {
      if (this.members.get(connection.peer)?.connection === connection) {
        this.handleCommand(connection.peer, message);
        return;
      }
      if (message?.type !== 'join' || message.proof !== await this.proof('guest', connection.peer, nonce)) return;
      if (!connection.open || !this.pendingControls.delete(connection)) return;
      clearTimeout(timer);
      if (this.members.size >= maxPeople || this.members.has(connection.peer)) {
        connection.send({ type: 'full' });
        setTimeout(() => connection.close(), 1000);
        return;
      }
      this.members.set(connection.peer, { id: connection.peer, name: `Convidado ${this.nextGuest++}`, connection, voice: message.voice === true, mic: null });
      this.publishState();
    });
  }

  joinOwner() {
    this.control = this.peer.connect(this.roomId, { metadata: protocol, serialization: 'json', reliable: true });
    let authenticated = false;
    this.control.on('data', async (message) => {
      if (!authenticated && message?.type === 'hello' && tokenPattern.test(message.nonce ?? '')) {
        if (message.proof !== await this.proof('host', this.id, message.nonce)) {
          this.close('Não foi possível validar este convite.');
          return;
        }
        const proof = await this.proof('guest', this.id, message.nonce);
        if (!this.control.open) return;
        authenticated = true;
        this.control.send({ type: 'join', proof, voice: true });
        return;
      }
      if (!authenticated || this.status === 'closed') return;
      switch (message?.type) {
        case 'state': this.applyState(message); break;
        case 'mark': this.receiveMark(message); break;
        case 'full': this.close('A sala está cheia. O limite é de 6 pessoas.'); break;
        case 'ended': this.close('O anfitrião encerrou a sala.'); break;
        case 'reject': this.captureRejected(message.token); break;
        case 'refresh': this.refreshCall(message); break;
      }
    });
    const lost = () => this.close(this.status === 'connecting'
      ? 'Não foi possível entrar na sala. Tente novamente.'
      : 'A conexão com o anfitrião foi encerrada.');
    this.control.on('close', lost);
    this.control.on('error', lost);
  }

  sendCommand(message) {
    if (this.owner) this.handleCommand(this.id, message);
    else if (this.control?.open) this.control.send(message);
  }

  handleCommand(id, message) {
    const member = this.members.get(id);
    if (this.status !== 'active' || !member) return;
    switch (message?.type) {
      case 'start':
        if (!tokenPattern.test(message.token ?? '')) return;
        if (!this.canTakeScreen(id)) {
          if (id === this.id) this.captureRejected(message.token);
          else this.members.get(id).connection.send({ type: 'reject', token: message.token });
          return;
        }
        this.presenter = { id, token: message.token };
        this.markSession = null;
        this.removeTurn(id);
        this.publishState();
        break;
      case 'stop':
        if (this.presenter?.id === id && this.presenter.token === message.token) {
          this.presenter = null;
          this.markSession = null;
          if (!this.turnOffer) this.offerNextTurn();
          this.publishState();
        }
        break;
      case 'mark-permission':
        if (this.presenter?.id === id && this.presenter.token === message.token && typeof message.enabled === 'boolean'
          && Boolean(this.markSession) !== message.enabled) {
          this.markSession = message.enabled ? randomToken() : null;
          this.publishState();
        }
        break;
      case 'mark':
        this.relayMark(member, message);
        break;
      case 'mic':
        if (member.voice && (message.token === null || tokenPattern.test(message.token ?? '')) && member.mic !== message.token) {
          member.mic = message.token;
          this.publishState();
        }
        break;
      case 'request-turn':
        if (member.voice && this.presenter && this.presenter.id !== id && !this.turnRequests.includes(id)) {
          this.turnRequests = [...this.turnRequests, id];
          this.publishState();
        }
        break;
      case 'cancel-turn':
        if (this.turnRequests.includes(id)) {
          this.removeTurn(id);
          if (!this.presenter && !this.turnOffer) this.offerNextTurn();
          this.publishState();
        }
        break;
      case 'pass-turn':
        if (this.presenter?.id === id && !this.turnOffer && this.turnRequests.length) {
          this.offerNextTurn();
          this.publishState();
        }
        break;
      case 'retry': {
        if (!this.presenter || this.presenter.id === id) return;
        const refresh = { type: 'refresh', guest: id, token: this.presenter.token };
        if (this.presenter.id === this.id) this.refreshCall(refresh);
        else this.members.get(this.presenter.id)?.connection.send(refresh);
        break;
      }
    }
  }

  relayMark(member, message) {
    if (!this.presenter || !this.markSession || message.session !== this.markSession || !validPoint(message.x, message.y)) return;
    if (message.tool !== 'pointer' && (message.tool !== 'draw' || !validPoint(message.fromX, message.fromY))) return;

    const now = performance.now();
    if (!member.markRate || now - member.markRate.start >= 1000) member.markRate = { start: now, count: 0 };
    if (member.markRate.count >= marksPerSecond) return;
    member.markRate.count += 1;

    const { tool, x, y, fromX, fromY } = message;
    const mark = { type: 'mark', by: member.id, session: this.markSession, tool, x, y };
    if (tool === 'draw') Object.assign(mark, { fromX, fromY });
    if (member.id !== this.id) this.receiveMark(mark);
    for (const { id, connection } of this.members.values()) {
      if (id !== member.id && connection?.open) connection.send(mark);
    }
  }

  receiveMark(mark) {
    if (this.status === 'active' && this.markSession && mark.session === this.markSession && this.people.some(({ id }) => id === mark.by)) {
      this.onMark(mark);
    }
  }

  canTakeScreen(id = this.id) {
    return this.turnOffer ? this.turnOffer === id : !this.presenter;
  }

  removeTurn(id) {
    this.turnRequests = this.turnRequests.filter((requester) => requester !== id);
    if (this.turnOffer === id) {
      clearTimeout(this.turnTimer);
      this.turnOffer = null;
    }
  }

  offerNextTurn() {
    const id = this.turnRequests[0];
    if (!id) return;
    this.turnOffer = id;
    this.turnTimer = setTimeout(() => {
      this.removeTurn(id);
      if (!this.presenter) this.offerNextTurn();
      this.publishState();
    }, turnWait);
  }

  startMicrophone(stream) {
    if (this.status === 'active' && this.voiceEnabled) return this.voice.start(stream, randomToken());
    stopStream(stream);
    return false;
  }

  publishState() {
    const people = Array.from(this.members.values(), ({ id, name, voice, mic }) => ({ id, name, voice, mic }));
    const state = {
      type: 'state', people, presenter: this.presenter, voiceEnabled: true, turnRequests: this.turnRequests,
      turnOffer: this.turnOffer, marksAvailable: true, markSession: this.markSession,
    };
    for (const { connection } of this.members.values()) {
      if (connection?.open) connection.send(state);
    }
    this.applyState(state);
  }

  applyState({ people, presenter, voiceEnabled, turnRequests, turnOffer, marksAvailable, markSession }) {
    if (!Array.isArray(people) || !people.some(({ id }) => id === this.id)) return;
    const changed = this.presentationToken !== presenter?.token;
    if (changed && this.capture?.token && this.capture.token === this.presentationToken) this.releaseCapture();
    this.people = people;
    this.presenter = presenter;
    this.voiceEnabled = voiceEnabled === true;
    this.turnRequests = turnRequests ?? [];
    this.turnOffer = turnOffer ?? null;
    this.marksAvailable = marksAvailable === true;
    this.markSession = markSession ?? null;
    this.presentationToken = presenter?.token;
    this.status = 'active';
    clearTimeout(this.connectTimer);

    if (changed) {
      this.removeRemote();
      this.clearOutgoing();
      this.videoAttempts = 0;
      this.videoRecovering = false;
      this.waitForVideo();
    }
    if (presenter?.id === this.id && this.capture?.token === presenter.token) {
      clearTimeout(this.capture.timer);
      this.callViewers();
      this.updateCaptureQuality();
    }
    for (const entry of this.incoming) this.answerCall(entry);
    if (this.voiceEnabled) this.voice.sync();
    this.onChange();
  }

  start(stream, profile) {
    if (this.status !== 'active' || !this.canTakeScreen() || this.capture || stream.getVideoTracks()[0]?.readyState !== 'live') {
      stopStream(stream);
      return false;
    }
    const token = randomToken();
    const timer = setTimeout(() => {
      this.stop();
      this.setNotice('A sala demorou para autorizar a transmissão. Tente novamente.');
    }, 6000);
    this.capture = { stream, token, timer, profile, senderProfiles: new WeakMap(), qualityUpdates: Promise.resolve() };
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      if (this.capture?.token === token) this.stop();
    }, { once: true });
    stream.getAudioTracks()[0]?.addEventListener('ended', () => this.onChange(), { once: true });
    this.sendCommand({ type: 'start', token });
    this.onChange();
    return true;
  }

  stop() {
    if (!this.capture) return;
    const token = this.capture.token;
    this.releaseCapture();
    this.sendCommand({ type: 'stop', token });
    this.onChange();
  }

  releaseCapture() {
    const { stream, timer } = this.capture;
    this.capture = null;
    clearTimeout(timer);
    stopStream(stream);
    this.clearOutgoing();
  }

  captureRejected(token) {
    if (this.capture?.token !== token) return;
    this.stop();
    this.setNotice('Sua vez terminou ou outra pessoa começou a apresentar. Tente novamente quando a tela estiver livre.');
  }

  setQuality(quality) {
    this.quality = quality;
    this.updateCaptureQuality();
  }

  updateCaptureQuality() {
    const capture = this.capture;
    if (!capture) return;
    capture.qualityUpdates = capture.qualityUpdates.then(async () => {
      if (this.capture !== capture) return;
      const profile = videoProfile(this.quality);
      const track = capture.stream.getVideoTracks()[0];
      if ('contentHint' in track) track.contentHint = profile.hint;
      if (capture.profile !== profile) {
        capture.profile = profile;
        await track.applyConstraints(captureConstraints(profile)).catch(() => {});
      }
      if (this.capture !== capture) return;
      await Promise.allSettled(Array.from(this.outgoing.values(), async (call) => {
        const connection = call.peerConnection;
        if (connection?.signalingState !== 'stable') return;
        const sender = connection.getSenders().find(({ track }) => track?.kind === 'video');
        if (sender && capture.senderProfiles.get(sender) !== profile && await limitSender(sender, profile)) {
          capture.senderProfiles.set(sender, profile);
        }
      }));
    });
  }

  callViewers() {
    const viewers = new Set(this.people.map(({ id }) => id));
    viewers.delete(this.id);
    for (const [id, call] of this.outgoing) {
      if (!viewers.has(id)) {
        this.outgoing.delete(id);
        call.close();
      }
    }
    for (const id of viewers) {
      if (!this.outgoing.has(id)) this.openCall(id);
    }
  }

  openCall(id) {
    if (!this.capture || this.peer.disconnected) return;
    const call = this.peer.call(id, this.capture.stream, { metadata: { protocol, token: this.capture.token } });
    if (!call) return;
    this.outgoing.set(id, call);
    const connection = call.peerConnection;
    connection?.addEventListener('signalingstatechange', () => {
      if (connection.signalingState === 'stable' && this.outgoing.get(id) === call) this.updateCaptureQuality();
    });
    call.on('error', () => call.close());
    call.on('close', () => {
      if (this.outgoing.get(id) === call) this.outgoing.delete(id);
    });
  }

  clearOutgoing() {
    for (const call of this.outgoing.values()) call.close();
    this.outgoing.clear();
  }

  acceptCall(call) {
    if (call.metadata?.protocol !== protocol || !tokenPattern.test(call.metadata.token ?? '') || this.incoming.size >= maxPeople) {
      call.close();
      return;
    }
    const entry = { call, timer: setTimeout(() => {
      this.incoming.delete(entry);
      call.close();
    }, 3500) };
    this.incoming.add(entry);
    this.answerCall(entry);
  }

  answerCall(entry) {
    const { call, timer } = entry;
    if (this.status !== 'active' || call.peer !== this.presenter?.id || call.metadata.token !== this.presenter.token) return;
    clearTimeout(timer);
    this.incoming.delete(entry);
    this.removeRemote();
    const remote = { call, stream: null, ready: false };
    this.remote = remote;
    const ready = () => {
      if (this.remote !== remote || remote.ready) return;
      const track = remote.stream?.getVideoTracks()[0];
      if (!track || track.muted || track.readyState !== 'live') return;
      remote.ready = true;
      this.videoAttempts = 0;
      this.videoTimeout = false;
      this.videoRecovering = false;
      clearTimeout(this.videoTimer);
      this.onChange();
    };
    const lost = () => {
      if (this.remote === remote) this.recoverVideo();
    };
    const observeTrack = (track) => {
      if (track.kind === 'video') {
        track.addEventListener('unmute', ready);
        track.addEventListener('ended', lost, { once: true });
      } else {
        track.addEventListener('ended', this.onChange, { once: true });
      }
    };
    call.on('stream', (stream) => {
      if (this.remote !== remote || remote.stream === stream) return;
      remote.stream = stream;
      for (const track of stream.getTracks()) observeTrack(track);
      stream.addEventListener('addtrack', ({ track }) => {
        observeTrack(track);
        ready();
        this.onChange();
      });
      ready();
    });
    call.on('close', lost);
    call.on('error', lost);
    call.answer();
    const connection = call.peerConnection;
    connection?.addEventListener('iceconnectionstatechange', () => {
      if (this.remote !== remote) return;
      clearTimeout(remote.disconnectTimer);
      if (connection.iceConnectionState === 'failed') lost();
      if (connection.iceConnectionState === 'disconnected') remote.disconnectTimer = setTimeout(lost, 3000);
    });
  }

  removeRemote() {
    const remote = this.remote;
    this.remote = null;
    clearTimeout(remote?.disconnectTimer);
    stopStream(remote?.stream);
    remote?.call.close();
  }

  waitForVideo() {
    clearTimeout(this.videoTimer);
    this.videoTimeout = false;
    if (!this.presenter || this.presenter.id === this.id) return;
    this.videoTimer = setTimeout(() => this.recoverVideo(), videoWait);
  }

  recoverVideo() {
    if (this.status !== 'active' || !this.presenter || this.presenter.id === this.id) return;
    this.removeRemote();
    if (this.videoAttempts >= 2) {
      clearTimeout(this.videoTimer);
      this.videoTimeout = true;
      this.videoRecovering = false;
    } else {
      this.videoAttempts += 1;
      this.videoRecovering = true;
      this.waitForVideo();
      this.sendCommand({ type: 'retry' });
    }
    this.onChange();
  }

  retryVideo() {
    this.videoAttempts = 0;
    this.recoverVideo();
  }

  refreshCall({ guest, token }) {
    if (this.presenter?.id !== this.id || this.capture?.token !== token || !this.people.some(({ id }) => id === guest)) return;
    this.outgoing.get(guest)?.close();
    this.openCall(guest);
  }

  setNotice(message) {
    this.notice = message;
    this.onChange();
  }

  close(message = '') {
    if (this.status === 'closed') return;
    this.status = 'closed';
    if (this.owner) {
      for (const { connection } of this.members.values()) {
        if (connection?.open) connection.send({ type: 'ended' });
      }
    }
    clearTimeout(this.connectTimer);
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.videoTimer);
    clearTimeout(this.turnTimer);
    this.voice.close();
    clearTimeout(this.capture?.timer);
    stopStream(this.capture?.stream);
    this.capture = null;
    this.removeRemote();
    this.clearOutgoing();
    for (const entry of this.incoming) clearTimeout(entry.timer);
    this.incoming.clear();
    this.peer?.destroy();
    this.members.clear();
    this.pendingControls.clear();
    this.people = [];
    this.presenter = null;
    this.markSession = null;
    this.turnRequests = [];
    this.turnOffer = null;
    this.notice = message;
    this.onChange();
  }

  get stream() {
    if (this.presenter?.id === this.id && this.capture) return this.capture.stream;
    return this.remote?.ready ? this.remote.stream : null;
  }
}
