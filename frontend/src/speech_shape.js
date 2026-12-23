// Small, quiet articulation. Spectrum is AnalyserNode dBFS, not byte-scaled dB.
// The controller smooths these targets in milliseconds, once per rendered frame.
export function speechShape(samples, spectrum, sampleRate) {
  let energy = 0;
  for (const v of samples) energy += v * v;
  const rms = Math.sqrt(energy / Math.max(1, samples.length));
  if (rms <= 0.006) return { open: 0, width: 0, form: 0 };

  const hz = sampleRate / (2 * spectrum.length);
  let mass = 0, moment = 0;
  for (let i = Math.ceil(180 / hz); i < spectrum.length && i * hz <= 3900; i++) {
    if (spectrum[i] < -86) continue;
    const amplitude = 10 ** (spectrum[i] / 20);
    mass += amplitude;
    moment += amplitude * i * hz;
  }
  const center = mass > 1e-6 ? moment / mass : 820;
  const voice = Math.min(1, (rms - 0.006) / 0.025);
  const width = 0.74 * Math.tanh((center - 820) / 510) * voice;
  // Quiet syllables remain visible. Bright consonants should not open the jaw.
  const hiss = Math.max(0, Math.min(1, (center - 1800) / 1350));
  const open = 0.49 * (1 - Math.exp(-(rms - 0.006) * 13)) * (1 - 0.5 * hiss);
  return { open, width, form: 0.28 * width - 0.055 * voice };
}