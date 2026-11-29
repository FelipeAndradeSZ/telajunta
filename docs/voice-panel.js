export class VoicePanel {
  constructor(ui) {
    this.ui = ui;
    this.message = '';
    ui.microphone.addEventListener('click', () => this.toggle());
    ui['voice-play'].addEventListener('click', () => this.room?.voice.playAll());
    ui['voice-volume'].addEventListener('input', () => {
      const value = ui['voice-volume'].value;
      ui['voice-volume-value'].textContent = `${value}%`;
      this.room?.voice.setVolume(Number(value) / 100);
    });
  }

  render(room) {
    const ui = this.ui;
    if (this.room !== room) this.message = '';
    this.room = room;
    const available = room?.status === 'active' && room.voiceEnabled;
    const local = room?.voice.local;
    if (this.meter && this.meter.stream !== local?.stream) {
      this.meter.context.close().catch(() => {});
      this.meter = null;
    }
    ui['voice-card'].hidden = !available;
    ui['voice-play'].hidden = !room?.voice.playbackBlocked;
    ui.microphone.disabled = !navigator.mediaDevices?.getUserMedia || Boolean(this.preparing);
    ui.microphone.toggleAttribute('data-live', Boolean(local));
    ui['mic-icon'].setAttribute('href', local ? '#i-mic' : '#i-mic-off');
    ui['mic-label'].textContent = this.preparing ? 'Abrindo microfone…' : local ? 'Desligar microfone' : 'Ligar microfone';
    ui['mic-level'].hidden = !local || !this.meter;
    const message = this.message || (!navigator.mediaDevices?.getUserMedia ? 'Este navegador permite ouvir a conversa.' : '');
    ui['voice-status'].textContent = message;
    ui['voice-status'].hidden = !message;
    if (available && !this.timer) this.timer = setInterval(() => this.updateLevels(), 300);
    if (!available && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async toggle() {
    const room = this.room;
    if (!room || room.status !== 'active' || this.preparing) return;
    this.message = '';
    if (room.voice.local) {
      room.voice.stop();
      return;
    }
    this.preparing = true;
    this.render(room);
    let context;
    try {
      const request = navigator.mediaDevices.getUserMedia({
        video: false,
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 } },
      });
      if (window.AudioContext) {
        try {
          context = new AudioContext();
          context.resume().catch(() => {});
        } catch {
          context = null;
        }
      }
      const stream = await request;
      if (!room.startMicrophone(stream)) return;
      if (context) {
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        context.createMediaStreamSource(stream).connect(analyser);
        this.meter = { stream, context, analyser, samples: new Float32Array(analyser.fftSize) };
      }
    } catch (error) {
      if (!room.voice.local) {
        this.message = error.name === 'NotAllowedError' ? 'Permita o acesso ao microfone no navegador e tente novamente.'
          : 'Não foi possível usar o microfone. Confira se há um dispositivo de entrada disponível.';
      }
    } finally {
      if (context && this.meter?.context !== context) context.close().catch(() => {});
      this.preparing = false;
      this.render(this.room);
    }
  }

  updateLevels() {
    const speaking = this.room.voice.speaking();
    if (this.meter) {
      const { analyser, samples } = this.meter;
      analyser.getFloatTimeDomainData(samples);
      const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
      this.ui['mic-level'].value = Math.min(rms * 6, 1);
      if (rms > 0.035) speaking.add(this.room.id);
    }
    for (const icon of this.ui.people.querySelectorAll('[data-mic]')) {
      const active = speaking.has(icon.dataset.mic);
      icon.toggleAttribute('data-speaking', active);
      icon.setAttribute('aria-label', active ? 'Falando' : 'Microfone ligado');
    }
  }
}
