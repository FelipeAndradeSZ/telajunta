const modes = {
  auto: { width: 1920, height: 1080, fps: 30, bitrate: 3_800_000, hint: 'detail' },
  economy: { width: 960, height: 540, fps: 24, bitrate: 900_000, hint: 'motion' },
  motion: { width: 1280, height: 720, fps: 60, bitrate: 2_400_000, hint: 'motion' },
  detail: { width: 2560, height: 1440, fps: 30, bitrate: 6_000_000, hint: 'detail' },
};

export function videoProfile(mode) {
  return modes[mode] ?? modes.auto;
}

export function captureConstraints(profile) {
  return {
    width: { max: profile.width },
    height: { max: profile.height },
    frameRate: { ideal: profile.fps, max: profile.fps },
  };
}

export async function limitSender(sender, profile) {
  const parameters = sender.getParameters();
  const encoding = parameters.encodings?.[0];
  if (!encoding || !sender.track) return false;

  const { width = 0, height = 0 } = sender.track.getSettings();
  encoding.maxBitrate = profile.bitrate;
  encoding.maxFramerate = profile.fps;
  encoding.scaleResolutionDownBy = Math.max(1, width / profile.width, height / profile.height);
  parameters.degradationPreference = profile.hint === 'detail' ? 'maintain-resolution' : 'maintain-framerate';

  try {
    await sender.setParameters(parameters);
    return true;
  } catch {
    // Some browsers reject resolution or frame-rate controls on screen senders.
    const fallback = sender.getParameters();
    if (!fallback.encodings?.[0]) return false;
    fallback.encodings[0].maxBitrate = profile.bitrate;
    return sender.setParameters(fallback).then(() => true, () => false);
  }
}
