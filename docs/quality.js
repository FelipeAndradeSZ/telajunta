const balanced = { width: 1280, height: 720, fps: 30, bitrate: 1_600_000, hint: 'motion' };
const economy = { width: 960, height: 540, fps: 24, bitrate: 900_000, hint: 'motion' };

const modes = {
  economy,
  motion: { width: 1280, height: 720, fps: 60, bitrate: 2_400_000, hint: 'motion' },
  detail: { width: 1920, height: 1080, fps: 30, bitrate: 2_600_000, hint: 'detail' },
};

export function videoProfile(mode, viewers) {
  return modes[mode] ?? (viewers >= 3 ? economy : balanced);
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
  if (!encoding || !sender.track) return;

  const { width = 0, height = 0 } = sender.track.getSettings();
  encoding.maxBitrate = profile.bitrate;
  encoding.maxFramerate = profile.fps;
  encoding.scaleResolutionDownBy = Math.max(1, width / profile.width, height / profile.height);
  parameters.degradationPreference = profile.hint === 'detail' ? 'maintain-resolution' : 'maintain-framerate';

  try {
    await sender.setParameters(parameters);
  } catch {
    // Some browsers reject resolution or frame-rate controls on screen senders.
    const fallback = sender.getParameters();
    if (!fallback.encodings?.[0]) return;
    fallback.encodings[0].maxBitrate = profile.bitrate;
    await sender.setParameters(fallback).catch(() => {});
  }
}
