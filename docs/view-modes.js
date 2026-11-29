export class ViewModes {
  constructor(ui, markup) {
    this.ui = ui;
    ui['focus-mode'].addEventListener('click', () => this.focus(!this.focused));
    ui['mini-player'].addEventListener('click', () => this.toggleMiniPlayer());
    ui['dock-close'].addEventListener('click', () => {
      this.dock(false);
      ui['mini-player'].focus();
    });
    for (const name of ['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged']) {
      ui.screen.addEventListener(name, () => this.renderMiniPlayer());
    }
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || ui['help-dialog'].open || document.fullscreenElement) return;
      if (markup.tool) markup.select(null);
      else if (this.docked || this.nativeOpen) this.toggleMiniPlayer();
      else if (this.focused) this.focus(false);
    });
  }

  sync(inRoom, watching) {
    this.watching = watching;
    this.ui['focus-mode'].hidden = !inRoom;
    this.ui['mini-player'].hidden = !watching;
    if (!inRoom && this.focused) this.focus(false);
    if (!watching && this.docked) this.dock(false);
    if (!watching && this.nativeOpen) this.closeNative().catch(() => {});
    this.renderMiniPlayer();
  }

  focus(enabled) {
    this.focused = enabled;
    document.body.toggleAttribute('data-focus', enabled);
    if (enabled) window.scrollTo(0, 0);
    this.ui['focus-mode'].setAttribute('aria-pressed', String(enabled));
    this.ui['focus-icon'].setAttribute('href', enabled ? '#i-shrink' : '#i-expand');
    this.ui['focus-mode'].title = enabled ? 'Sair do modo foco' : 'Modo foco';
  }

  get nativeOpen() {
    const screen = this.ui.screen;
    return document.pictureInPictureElement === screen || screen.webkitPresentationMode === 'picture-in-picture';
  }

  get nativeAvailable() {
    const screen = this.ui.screen;
    return Boolean(document.pictureInPictureEnabled && screen.requestPictureInPicture)
      || Boolean(screen.webkitSupportsPresentationMode?.('picture-in-picture') && screen.webkitSetPresentationMode);
  }

  async closeNative() {
    if (document.pictureInPictureElement === this.ui.screen) await document.exitPictureInPicture();
    else if (this.ui.screen.webkitPresentationMode === 'picture-in-picture') this.ui.screen.webkitSetPresentationMode('inline');
  }

  async toggleMiniPlayer() {
    if (this.busy) return;
    if (this.docked) {
      this.dock(false);
      return;
    }
    if (this.nativeOpen) {
      await this.closeNative().catch(() => {});
      this.renderMiniPlayer();
      return;
    }
    if (!this.watching) return;
    if (this.nativeAvailable) {
      this.busy = true;
      try {
        const screen = this.ui.screen;
        if (document.pictureInPictureEnabled && screen.requestPictureInPicture) await screen.requestPictureInPicture();
        else screen.webkitSetPresentationMode('picture-in-picture');
        if (!this.watching) await this.closeNative();
        this.renderMiniPlayer();
        return;
      } catch {
        // Keep the stream visible in the page when the browser declines a floating window.
      } finally {
        this.busy = false;
      }
    }
    if (this.watching) this.dock(true);
  }

  dock(enabled) {
    this.docked = enabled;
    this.ui['video-surface'].toggleAttribute('data-docked', enabled);
    this.ui['dock-close'].hidden = !enabled;
    this.ui['dock-status'].hidden = !enabled;
    this.renderMiniPlayer();
  }

  renderMiniPlayer() {
    const enabled = this.docked || this.nativeOpen;
    this.ui['mini-player'].setAttribute('aria-pressed', String(enabled));
    this.ui['mini-player'].title = enabled ? 'Fechar mini-player' : this.nativeAvailable ? 'Mini-player' : 'Mini-player nesta página';
  }
}
