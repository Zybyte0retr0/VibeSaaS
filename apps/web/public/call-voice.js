// Quem está falando, medido no próprio navegador (AnalyserNode). Nada sai daqui. Entra no primeiro bloco acima do limiar e só
// solta depois de `holdMs` abaixo do limiar menor, para a foto e o anel não piscarem entre as sílabas. Mudo nunca conta.
globalThis.talkbyteVoice = {
  rms(samples) {
    let sum = 0;
    for (const value of samples) sum += value * value;
    return Math.sqrt(sum / (samples.length || 1));
  },
  detector({ start = 0.035, stop = 0.02, holdMs = 300 } = {}) {
    let speaking = false;
    let loud = 0;
    return (level, now, muted) => {
      if (muted) return (speaking = false);
      if (level >= (speaking ? stop : start)) {
        speaking = true;
        loud = now;
      } else if (speaking && now - loud >= holdMs) speaking = false;
      return speaking;
    };
  }
};
