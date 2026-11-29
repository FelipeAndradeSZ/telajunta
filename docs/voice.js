const waitForState = 4500;
const maxPendingCalls = 8;

function stopTracks(stream) {
  for (const track of stream.getTracks()) track.stop();
}

export class Voice {
  constructor(room, protocol) {
    this.room = room;
    this.protocol = protocol;
    this.volume = 0.8;
    this.outgoing = new Map();
    this.incoming = new Map();
    this.pending = new Set();
  }

  start(stream, token) {
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState !== 'live' || this.local) {
      stopTracks(stream);
      return false;
    }
    if ('contentHint' in track) track.contentHint = 'speech';
    const timer = setTimeout(() => {
      this.stop();
      this.room.setNotice('O microfone não conseguiu entrar na conversa. Tente ligá-lo novamente.');
    }, 6000);
    this.local = { stream, token, timer };
    track.addEventListener('ended', () => {
      if (this.local?.token === token) this.stop();
    }, { once: true });
    this.room.sendCommand({ type: 'mic', token });
    this.room.onChange();
    return true;
  }

  stop() {
    this.releaseMicrophone();
    this.room.sendCommand({ type: 'mic', token: null });
    this.room.onChange();
  }

  releaseMicrophone() {
    if (!this.local) return;
    clearTimeout(this.local.timer);
    stopTracks(this.local.stream);
    this.local = null;
    for (const id of this.outgoing.keys()) this.removeOutgoing(id);
  }

  sync() {
    const roster = new Map(this.room.people.filter(({ voice }) => voice).map((person) => [person.id, person]));
    const live = this.local && roster.get(this.room.id)?.mic === this.local.token;
    if (live) clearTimeout(this.local.timer);
    roster.delete(this.room.id);

    for (const id of this.outgoing.keys()) {
      if (!live || !roster.has(id)) this.removeOutgoing(id);
    }
    if (live) {
      for (const id of roster.keys()) {
        if (!this.outgoing.has(id)) this.outgoing.set(id, { id, attempts: 0 });
        this.placeCall(this.outgoing.get(id));
      }
    }
    for (const [id, entry] of this.incoming) {
      if (roster.get(id)?.mic !== entry.token) this.removeIncoming(id);
    }
    for (const entry of this.pending) this.answer(entry, roster);
  }

  placeCall(entry) {
    const { peer } = this.room;
    if (!this.local || entry.call || entry.retryTimer || entry.attempts >= 3 || peer.disconnected) return;
    entry.attempts += 1;
    const call = peer.call(entry.id, this.local.stream, { metadata: { kind: 'voice', protocol: this.protocol, token: this.local.token } });
    if (!call) return;
    entry.call = call;
    const retry = () => {
      if (entry.call !== call || this.outgoing.get(entry.id) !== entry) return;
      entry.call = null;
      clearTimeout(entry.disconnectTimer);
      call.close();
      if (entry.attempts < 3) {
        entry.retryTimer = setTimeout(() => {
          entry.retryTimer = null;
          this.placeCall(entry);
        }, 1000);
      }
    };
    call.on('close', retry);
    call.on('error', retry);
    const connection = call.peerConnection;
    connection?.addEventListener('iceconnectionstatechange', () => {
      if (entry.call !== call) return;
      clearTimeout(entry.disconnectTimer);
      if (connection.iceConnectionState === 'failed') retry();
      if (connection.iceConnectionState === 'disconnected') entry.disconnectTimer = setTimeout(retry, 3000);
      if (connection.iceConnectionState === 'connected' || connection.iceConnectionState === 'completed') entry.attempts = 1;
    });
  }

  removeOutgoing(id) {
    const entry = this.outgoing.get(id);
    this.outgoing.delete(id);
    clearTimeout(entry.retryTimer);
    clearTimeout(entry.disconnectTimer);
    entry.call?.close();
  }

  accept(call) {
    if (call.metadata?.kind !== 'voice') return false;
    if (call.metadata.protocol !== this.protocol || !/^[a-f0-9]{32}$/.test(call.metadata.token ?? '') || this.pending.size >= maxPendingCalls) {
      call.close();
      return true;
    }
    const entry = { call, timer: setTimeout(() => {
      this.pending.delete(entry);
      call.close();
    }, waitForState) };
    this.pending.add(entry);
    const roster = new Map(this.room.people.filter(({ voice }) => voice).map((person) => [person.id, person]));
    this.answer(entry, roster);
    return true;
  }

  answer(pending, roster) {
    const { call, timer } = pending;
    const id = call.peer;
    const token = call.metadata.token;
    if (roster.get(id)?.mic !== token || this.room.status !== 'active' || !this.room.voiceEnabled) return;
    clearTimeout(timer);
    this.pending.delete(pending);
    this.removeIncoming(id);
    const audio = document.createElement('audio');
    audio.volume = this.volume;
    document.getElementById('voice-output').append(audio);
    const entry = { call, audio, token, blocked: false };
    this.incoming.set(id, entry);
    call.on('stream', (stream) => {
      if (this.incoming.get(id) !== entry || audio.srcObject || !stream.getAudioTracks().length) return;
      audio.srcObject = new MediaStream(stream.getAudioTracks());
      this.play(entry);
    });
    const lost = () => {
      if (this.incoming.get(id) === entry) this.removeIncoming(id);
    };
    call.on('close', lost);
    call.on('error', lost);
    call.answer();
  }

  removeIncoming(id) {
    const entry = this.incoming.get(id);
    if (!entry) return;
    this.incoming.delete(id);
    entry.audio.pause();
    entry.audio.srcObject = null;
    entry.audio.remove();
    entry.call.close();
    if (entry.blocked && this.room.status === 'active') this.room.onChange();
  }

  async play(entry) {
    if (!entry.audio.srcObject) return;
    try {
      await entry.audio.play();
      entry.blocked = false;
    } catch {
      entry.blocked = Boolean(entry.audio.srcObject);
    }
    if (this.room.status === 'active') this.room.onChange();
  }

  playAll() {
    for (const entry of this.incoming.values()) this.play(entry);
  }

  setVolume(value) {
    this.volume = value;
    for (const { audio } of this.incoming.values()) audio.volume = value;
  }

  speaking() {
    const now = performance.now();
    const ids = new Set();
    for (const [id, { call }] of this.incoming) {
      const receiver = call.peerConnection?.getReceivers().find(({ track }) => track?.kind === 'audio');
      const sources = receiver?.getSynchronizationSources?.() ?? [];
      if (sources.some(({ audioLevel, timestamp }) => audioLevel >= 0.035 && now - timestamp < 450)) ids.add(id);
    }
    return ids;
  }

  get playbackBlocked() {
    return Array.from(this.incoming.values()).some(({ blocked }) => blocked);
  }

  close() {
    this.releaseMicrophone();
    for (const id of this.incoming.keys()) this.removeIncoming(id);
    for (const { call, timer } of this.pending) {
      clearTimeout(timer);
      call.close();
    }
    this.pending.clear();
  }
}
