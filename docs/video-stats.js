export async function videoStats(room) {
  const sending = room.presenter?.id === room.id;
  const calls = sending ? Array.from(room.outgoing.values()) : [room.remote?.call];
  const reports = await Promise.allSettled(calls.map((call) => call?.peerConnection?.getStats()));
  const routes = [];
  const fps = [];
  for (const { value: report } of reports) {
    if (!report) continue;
    for (const row of report.values()) {
      if (row.type === (sending ? 'outbound-rtp' : 'inbound-rtp') && row.kind === 'video' && Number.isFinite(row.framesPerSecond)) {
        fps.push(row.framesPerSecond);
      }
      if (row.type !== 'transport' || !row.selectedCandidatePairId) continue;
      const pair = report.get(row.selectedCandidatePairId);
      if (!pair) continue;
      const candidates = [report.get(pair.localCandidateId), report.get(pair.remoteCandidateId)];
      routes.push({ rtt: pair.currentRoundTripTime, relay: candidates.some((candidate) => candidate?.candidateType === 'relay') });
    }
  }
  const times = routes.map(({ rtt }) => rtt).filter(Number.isFinite);
  return {
    fps: fps.length ? Math.round(Math.min(...fps)) : null,
    rtt: times.length ? Math.round(Math.max(...times) * 1000) : null,
    relay: routes.length ? routes.some(({ relay }) => relay) : null,
  };
}
