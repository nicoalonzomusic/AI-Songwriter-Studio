// High-precision DSP BPM and Musical Key detection for AI Songwriter Studio

export interface BpmDetectionResult {
  bpm: number | null;
  confidence: number;
  candidates: number[];
}

export interface KeyDetectionResult {
  key: string;
  confidence: number;
  runnerUp: string;
}

export interface FullAudioDspAnalysis {
  estimatedBpm: number | null;
  bpmConfidence: number;
  bpmCandidates: number[];
  estimatedKey: string;
  keyConfidence: number;
  vibeSummary: string;
  durationSec: number;
  channels: number;
}

const NOTE_NAMES_SHARP_MAJ = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const NOTE_NAMES_MIN = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];

// Temperley (2005) + Sha'ath EDMA blended key-finding profiles for modern pop/hip-hop/electronic/rock
const PROF_MAJ = [5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.7, 2.0, 3.5, 2.2, 3.8];
const PROF_MIN = [5.0, 2.0, 3.5, 4.5, 2.2, 4.0, 2.0, 4.7, 4.0, 2.2, 3.8, 2.6];

function fftInPlace(re: Float32Array, im: Float32Array): Float32Array {
  const n = re.length;
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    for (let i = 0; i < n; i += size) {
      for (let k = 0; k < half; k++) {
        const angle = k * step;
        const wr = Math.cos(angle);
        const wi = Math.sin(angle);
        const idx = i + k + half;
        const tr = wr * re[idx] - wi * im[idx];
        const ti = wr * im[idx] + wi * re[idx];
        re[idx] = re[i + k] - tr;
        im[idx] = im[i + k] - ti;
        re[i + k] += tr;
        im[i + k] += ti;
      }
    }
  }
  const mag = new Float32Array(n >> 1);
  for (let i = 0; i < mag.length; i++) {
    mag[i] = Math.hypot(re[i], im[i]);
  }
  return mag;
}

function pearsonCorr12(a: number[], b: number[]): number {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < 12; i++) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const den = Math.sqrt(da * db);
  return den > 1e-12 ? num / den : 0;
}

/**
 * Pick the most musically active 60-90s segment so ambient intros/outros don't skew BPM.
 */
function selectActiveAnalysisSlice(mono: Float32Array, sr: number, maxSec = 75): { slice: Float32Array; offset: number } {
  const maxSamples = Math.round(sr * maxSec);
  if (mono.length <= maxSamples) {
    return { slice: mono, offset: 0 };
  }
  const winSec = Math.round(sr * 1);
  const numSecs = Math.floor(mono.length / winSec);
  const secRms = new Float64Array(numSecs);
  for (let s = 0; s < numSecs; s++) {
    const start = s * winSec;
    let sum = 0;
    for (let i = start; i < start + winSec; i += 4) {
      const v = mono[i];
      sum += v * v;
    }
    secRms[s] = Math.sqrt(sum / (winSec / 4));
  }
  const winSecsCount = Math.min(numSecs, Math.round(maxSec));
  let curSum = 0;
  for (let s = 0; s < winSecsCount; s++) curSum += secRms[s];
  let bestSum = curSum;
  let bestStartSec = 0;
  for (let s = winSecsCount; s < numSecs; s++) {
    curSum += secRms[s] - secRms[s - winSecsCount];
    if (curSum > bestSum) {
      bestSum = curSum;
      bestStartSec = s - winSecsCount + 1;
    }
  }
  const startIdx = bestStartSec * winSec;
  const endIdx = Math.min(mono.length, startIdx + maxSamples);
  return { slice: mono.subarray(startIdx, endIdx), offset: startIdx };
}

/**
 * Multi-band STFT spectral flux + comb-filterbank + beat-grid phase correlation BPM detector.
 */
export function detectExactBpmDetailed(mono: Float32Array, sr: number): BpmDetectionResult {
  if (mono.length < sr * 1.5 || sr <= 0) {
    return { bpm: null, confidence: 0, candidates: [] };
  }

  // Downsample gently if sr > 24kHz using simple box-averaging antialias filter to ~22050Hz
  const ds = sr >= 36000 ? 2 : 1;
  const workSr = sr / ds;
  const { slice: activeRaw } = selectActiveAnalysisSlice(mono, sr, 75);
  const workLen = Math.floor(activeRaw.length / ds);
  const work = new Float32Array(workLen);
  if (ds === 1) {
    work.set(activeRaw.subarray(0, workLen));
  } else {
    for (let i = 0; i < workLen; i++) {
      work[i] = 0.5 * (activeRaw[i * 2] + activeRaw[i * 2 + 1]);
    }
  }

  const fftSize = 1024;
  const hop = Math.max(96, Math.round(workSr * 0.005)); // ~5ms hop (~200 Hz ODF for sub-0.2 BPM accuracy)
  const envRate = workSr / hop;
  const nFrames = Math.floor((workLen - fftSize) / hop);
  if (nFrames < 120) {
    return { bpm: null, confidence: 0, candidates: [] };
  }

  const hann = new Float32Array(fftSize);
  for (let k = 0; k < fftSize; k++) {
    hann[k] = 0.5 * (1 - Math.cos((2 * Math.PI * k) / (fftSize - 1)));
  }

  const binHz = workSr / fftSize;
  const bSubEnd = Math.min((fftSize >> 1) - 1, Math.round(160 / binHz));
  const bSnareEnd = Math.min((fftSize >> 1) - 1, Math.round(800 / binHz));
  const bMidEnd = Math.min((fftSize >> 1) - 1, Math.round(3200 / binHz));
  const bHighEnd = Math.min((fftSize >> 1) - 1, Math.round(9000 / binHz));

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const prevLog = new Float32Array(bHighEnd + 1);
  const fluxSub = new Float64Array(nFrames);
  const fluxSnare = new Float64Array(nFrames);
  const fluxMid = new Float64Array(nFrames);
  const fluxHigh = new Float64Array(nFrames);

  for (let f = 0; f < nFrames; f++) {
    const start = f * hop;
    for (let k = 0; k < fftSize; k++) {
      re[k] = work[start + k] * hann[k];
      im[k] = 0;
    }
    const mag = fftInPlace(re, im);

    let dSub = 0;
    let dSnare = 0;
    let dMid = 0;
    let dHigh = 0;

    for (let b = 1; b <= bHighEnd; b++) {
      const lm = Math.log1p(25 * mag[b]);
      const diff = lm - prevLog[b];
      prevLog[b] = lm;
      if (f === 0 || diff <= 0) continue;
      if (b <= bSubEnd) dSub += diff;
      else if (b <= bSnareEnd) dSnare += diff;
      else if (b <= bMidEnd) dMid += diff;
      else dHigh += diff;
    }
    fluxSub[f] = dSub;
    fluxSnare[f] = dSnare;
    fluxMid[f] = dMid;
    fluxHigh[f] = dHigh;
  }

  const normalizeBand = (arr: Float64Array): Float64Array => {
    const out = new Float64Array(nFrames);
    let maxVal = 1e-9;
    for (let i = 0; i < nFrames; i++) if (arr[i] > maxVal) maxVal = arr[i];
    for (let i = 0; i < nFrames; i++) out[i] = arr[i] / maxVal;
    return out;
  };

  const nSub = normalizeBand(fluxSub);
  const nSnare = normalizeBand(fluxSnare);
  const nMid = normalizeBand(fluxMid);
  const nHigh = normalizeBand(fluxHigh);

  const rawOdf = new Float64Array(nFrames);
  for (let t = 0; t < nFrames; t++) {
    rawOdf[t] = 1.9 * nSub[t] + 1.45 * nSnare[t] + 1.0 * nMid[t] + 0.85 * nHigh[t];
  }

  // Adaptive local baseline subtraction + soft whitening (~140ms half-window)
  const win = Math.max(14, Math.round((envRate * 0.14)));
  const odf = new Float64Array(nFrames);
  let odfEnergy = 0;
  for (let t = 0; t < nFrames; t++) {
    const lo = Math.max(0, t - win);
    const hi = Math.min(nFrames, t + win + 1);
    let m = 0;
    for (let k = lo; k < hi; k++) m += rawOdf[k];
    const centered = Math.max(0, rawOdf[t] - (m / (hi - lo)) * 1.04);
    odf[t] = centered;
    odfEnergy += centered * centered;
  }
  if (odfEnergy < 1e-6) {
    return { bpm: null, confidence: 0, candidates: [] };
  }

  const minLag = Math.max(4, Math.floor((envRate * 60) / 215));
  const maxLag = Math.min(nFrames >> 1, Math.ceil((envRate * 60) / 38));
  if (maxLag <= minLag + 2) {
    return { bpm: null, confidence: 0, candidates: [] };
  }

  const acf = new Float64Array(maxLag + 3);
  let meanAcf = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    const lim = nFrames - lag;
    for (let i = 0; i < lim; i++) s += odf[i] * odf[i + lag];
    const val = s / Math.max(1, lim);
    acf[lag] = val;
    meanAcf += val;
  }
  meanAcf /= Math.max(1, maxLag - minLag + 1);

  const acfInterp = (lagF: number): number => {
    if (lagF < minLag || lagF >= maxLag) return 0;
    const i0 = Math.floor(lagF);
    const frac = lagF - i0;
    return acf[i0] * (1 - frac) + acf[i0 + 1] * frac;
  };

  // Exact fractional-position ODF sampler (avoids integer frame snapping on narrow transient peaks)
  const odfSampleFrac = (pos: number): number => {
    if (pos < 0 || pos >= nFrames - 1) return 0;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    return odf[i0] * (1 - frac) + odf[i0 + 1] * frac;
  };

  // Phase-aligned beat comb evaluator for any exact period lagF
  const phaseCombScore = (lagF: number): number => {
    const phaseSteps = Math.min(64, Math.max(16, Math.round(lagF)));
    let bestPhase = 0;
    for (let ps = 0; ps < phaseSteps; ps++) {
      const phi = (ps / phaseSteps) * lagF;
      let hitSum = 0;
      let count = 0;
      for (let pos = phi; pos < nFrames - 1; pos += lagF) {
        const c = odfSampleFrac(pos);
        const l = odfSampleFrac(pos - 0.8);
        const r = odfSampleFrac(pos + 0.8);
        hitSum += Math.max(c, 0.85 * l, 0.85 * r);
        count++;
      }
      if (count > 0) {
        const avg = hitSum / count;
        if (avg > bestPhase) bestPhase = avg;
      }
    }
    return bestPhase;
  };

  // Evaluate tempo grid 50.0 .. 190.0 BPM at 0.25 BPM resolution
  const bpmMin = 50;
  const bpmMax = 190;
  const gridStep = 0.25;
  const gridCount = Math.round((bpmMax - bpmMin) / gridStep) + 1;
  const gridScores = new Float64Array(gridCount);

  let maxAcfComb = 1e-9;
  for (let i = 0; i < gridCount; i++) {
    const bpm = bpmMin + i * gridStep;
    const lag = (envRate * 60) / bpm;
    const c1 = acfInterp(lag);
    const c2 = acfInterp(lag * 2);
    const c3 = acfInterp(lag * 3);
    const c4 = acfInterp(lag * 4);
    const acfComb = 0.52 * c1 + 0.26 * c2 + 0.14 * c3 + 0.08 * c4;
    if (acfComb > maxAcfComb) maxAcfComb = acfComb;
    gridScores[i] = acfComb;
  }

  // Refine top BPM peaks using phase-aligned beat comb scoring
  const indexed = Array.from({ length: gridCount }, (_, i) => ({
    idx: i,
    bpm: bpmMin + i * gridStep,
    acfScore: gridScores[i] / maxAcfComb,
  }));
  indexed.sort((a, b) => b.acfScore - a.acfScore);

  const shortList: Array<{ bpm: number; score: number; acfNorm: number }> = [];
  for (const item of indexed) {
    if (shortList.some((s) => Math.abs(s.bpm - item.bpm) < 1.2)) continue;
    const lag = (envRate * 60) / item.bpm;
    const pComb = phaseCombScore(lag);
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(item.bpm / 112) / 0.65, 2));
    const combined = (0.64 * item.acfScore + 0.36 * Math.min(1, pComb * 1.4)) * (0.9 + 0.1 * prior);
    shortList.push({ bpm: item.bpm, score: combined, acfNorm: item.acfScore });
    if (shortList.length >= 16) break;
  }

  shortList.sort((a, b) => b.score - a.score);
  const top = shortList[0];
  if (!top) return { bpm: null, confidence: 0, candidates: [] };

  let bestBpm = top.bpm;
  // Local fine refinement ±1.2 BPM around top peak combining exact multi-beat ACF + fractional phase comb
  const fineStep = 0.1;
  let fineBestBpm = bestBpm;
  let fineBestVal = -1;
  for (let b = Math.max(45, bestBpm - 1.2); b <= Math.min(200, bestBpm + 1.2); b += fineStep) {
    const lag = (envRate * 60) / b;
    const acfLocal = 0.55 * acfInterp(lag) + 0.3 * acfInterp(lag * 2) + 0.15 * acfInterp(lag * 4);
    const combLocal = phaseCombScore(lag);
    const val = (0.55 * acfLocal) / Math.max(1e-9, maxAcfComb) + 0.45 * combLocal;
    if (val > fineBestVal) {
      fineBestVal = val;
      fineBestBpm = b;
    }
  }
  bestBpm = fineBestBpm;

  const directBest = acfInterp((envRate * 60) / Math.max(1, bestBpm));
  if (bestBpm <= 0 || directBest < Math.max(1e-7, meanAcf * 1.28)) {
    return { bpm: null, confidence: 0, candidates: [] };
  }

  // Octave disambiguation (half/double tempo)
  if (bestBpm < 76 && bestBpm * 2 <= 172) {
    const doubleLag = (envRate * 60) / (bestBpm * 2);
    if (acfInterp(doubleLag) > 0.78 * directBest) {
      bestBpm *= 2;
    }
  } else if (bestBpm > 152) {
    const halfLag = (envRate * 60) / (bestBpm * 0.5);
    if (acfInterp(halfLag) > 1.06 * directBest) {
      bestBpm *= 0.5;
    }
  }

  const roundedBest = Math.round(bestBpm);
  const ratioOverMean = directBest / Math.max(1e-9, meanAcf);
  const confidence = Math.max(0.1, Math.min(0.99, (ratioOverMean - 1.2) / 3.5));

  const candSet = new Set<number>([roundedBest]);
  for (const s of shortList) {
    const r = Math.round(s.bpm);
    if (!Array.from(candSet).some((x) => Math.abs(x - r) <= 1)) {
      candSet.add(r);
    }
    if (candSet.size >= 3) break;
  }

  return {
    bpm: roundedBest,
    confidence: Number(confidence.toFixed(3)),
    candidates: Array.from(candSet),
  };
}

/**
 * High-resolution 8192-point chroma + bass-root + tuning-calibrated Key detection.
 */
export function detectExactKeyDetailed(mono: Float32Array, sr: number): KeyDetectionResult {
  if (mono.length < 4096 || sr <= 0) {
    return { key: '', confidence: 0, runnerUp: '' };
  }

  // Decimate cleanly with simple box averaging to ~11025 Hz -> 8192-pt FFT gives 1.346 Hz/bin!
  const ds = Math.max(1, Math.round(sr / 11025));
  const workSr = sr / ds;
  const workLen = Math.floor(mono.length / ds);
  const work = new Float32Array(workLen);
  if (ds === 1) {
    work.set(mono.subarray(0, workLen));
  } else {
    for (let i = 0; i < workLen; i++) {
      let acc = 0;
      const base = i * ds;
      for (let d = 0; d < ds; d++) acc += mono[base + d];
      work[i] = acc / ds;
    }
  }

  let fftSize = 8192;
  if (workLen < fftSize) fftSize = workLen >= 4096 ? 4096 : workLen >= 2048 ? 2048 : 1024;
  if (workLen < fftSize) {
    return { key: '', confidence: 0, runnerUp: '' };
  }

  const binHz = workSr / fftSize;
  const minBin = Math.max(1, Math.floor(45 / binHz));
  const maxBin = Math.min((fftSize >> 1) - 1, Math.ceil(2200 / binHz));
  const bassMaxBin = Math.min(maxBin, Math.ceil(265 / binHz));
  if (maxBin <= minBin) {
    return { key: '', confidence: 0, runnerUp: '' };
  }

  const hann = new Float32Array(fftSize);
  for (let k = 0; k < fftSize; k++) {
    hann[k] = 0.5 * (1 - Math.cos((2 * Math.PI * k) / (fftSize - 1)));
  }

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);

  const maxFrames = 48;
  const step = Math.max(fftSize >> 1, Math.floor((workLen - fftSize) / maxFrames));
  const avgMag = new Float64Array((fftSize >> 1) + 1);
  let usedFrames = 0;

  // First pass: accumulate spectral magnitudes over active frames
  for (let pos = 0; pos + fftSize <= workLen && usedFrames < maxFrames; pos += step) {
    let frameE = 0;
    for (let k = 0; k < fftSize; k++) {
      const s = work[pos + k];
      frameE += s * s;
      re[k] = s * hann[k];
      im[k] = 0;
    }
    if (frameE / fftSize < 1e-7) continue;
    const mag = fftInPlace(re, im);
    for (let b = minBin; b <= maxBin; b++) {
      avgMag[b] += mag[b];
    }
    usedFrames++;
  }

  if (usedFrames === 0) {
    return { key: '', confidence: 0, runnerUp: '' };
  }

  // Estimate global micro-tuning deviation in semitones [-0.5, +0.5]
  let tuneCos = 0;
  let tuneSin = 0;
  for (let b = Math.max(minBin, Math.floor(100 / binHz)); b <= Math.min(maxBin, Math.ceil(1200 / binHz)); b++) {
    const hz = b * binHz;
    const midi = 69 + 12 * Math.log2(hz / 440);
    const dev = midi - Math.round(midi); // [-0.5, 0.5]
    const w = avgMag[b] * avgMag[b];
    tuneCos += w * Math.cos(2 * Math.PI * dev);
    tuneSin += w * Math.sin(2 * Math.PI * dev);
  }
  const tuningShiftSemitones = Math.atan2(tuneSin, tuneCos) / (2 * Math.PI);

  // Build Full Chroma and Bass Root Chroma using local spectral peak emphasis
  const fullChroma = new Float64Array(12);
  const bassChroma = new Float64Array(12);
  for (let b = minBin; b <= maxBin; b++) {
    const m = avgMag[b];
    // Boost tonal peaks relative to broadband noise floor
    const isPeak = m >= avgMag[Math.max(minBin, b - 1)] && m >= avgMag[Math.min(maxBin, b + 1)];
    const peakWeight = isPeak ? 1.85 : 0.45;
    const hz = b * binHz;
    const midi = 69 + 12 * Math.log2(hz / 440) - tuningShiftSemitones;
    const rounded = Math.round(midi);
    const dev = Math.abs(midi - rounded);
    const pitchKernel = Math.exp(-0.5 * Math.pow(dev / 0.28, 2));
    if (pitchKernel < 0.05) continue;

    const pc = ((rounded % 12) + 12) % 12;
    // Slight weighting toward harmonic core (110Hz - 880Hz)
    const freqWeight = hz >= 100 && hz <= 900 ? 1.2 : 0.9;
    const contrib = m * peakWeight * pitchKernel * freqWeight;
    fullChroma[pc] += contrib;
    if (b <= bassMaxBin) {
      const bassFreqBoost = hz <= 165 ? 1.45 : 1.0;
      bassChroma[pc] += m * peakWeight * pitchKernel * bassFreqBoost;
    }
  }

  let totFull = 0;
  let totBass = 0;
  for (let i = 0; i < 12; i++) {
    totFull += fullChroma[i];
    totBass += bassChroma[i];
  }
  if (totFull <= 1e-9) {
    return { key: '', confidence: 0, runnerUp: '' };
  }

  const combined = new Array<number>(12);
  const bassNorm = new Array<number>(12);
  for (let i = 0; i < 12; i++) {
    const fn = fullChroma[i] / totFull;
    const bn = totBass > 1e-9 ? bassChroma[i] / totBass : fn;
    bassNorm[i] = bn;
    combined[i] = 0.78 * fn + 0.22 * bn;
  }

  const candidates: Array<{ key: string; score: number }> = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    const rot: number[] = [];
    for (let i = 0; i < 12; i++) rot.push(combined[(tonic + i) % 12]);
    // Bass tonic strength breaks ties cleanly between relative major/minor (e.g. C major vs A minor)
    const bassTonicBonus = 0.22 * bassNorm[tonic] + 0.08 * bassNorm[(tonic + 7) % 12];
    const sMaj = pearsonCorr12(rot, PROF_MAJ) + bassTonicBonus;
    const sMin = pearsonCorr12(rot, PROF_MIN) + bassTonicBonus;
    candidates.push({ key: `${NOTE_NAMES_SHARP_MAJ[tonic]} major`, score: sMaj });
    candidates.push({ key: `${NOTE_NAMES_MIN[tonic]} minor`, score: sMin });
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const second = candidates[1];
  if (!best || best.score < 0.25) {
    return { key: '', confidence: 0, runnerUp: '' };
  }
  const margin = Math.max(0, best.score - (second?.score ?? 0));
  const conf = Math.max(0.15, Math.min(0.99, best.score * 0.72 + margin * 1.6));
  return {
    key: best.key,
    confidence: Number(conf.toFixed(3)),
    runnerUp: second?.key || '',
  };
}

export function analyzeMonoAudioDsp(
  mono: Float32Array,
  sr: number,
  channels = 1,
  durSec?: number
): FullAudioDspAnalysis {
  const total = mono.length;
  const dur = durSec ?? total / Math.max(1, sr);
  if (total < 1024 || sr <= 0) {
    return {
      estimatedBpm: null,
      bpmConfidence: 0,
      bpmCandidates: [],
      estimatedKey: '',
      keyConfidence: 0,
      vibeSummary: `Uploaded audio (${dur.toFixed(1)}s)`,
      durationSec: dur,
      channels,
    };
  }

  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < total; i++) {
    const v = mono[i];
    sumSq += v * v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
  }
  const rms = Math.sqrt(sumSq / total);
  const crest = peak / Math.max(rms, 1e-6);

  const fftSize = 1024;
  const frames = 24;
  const step = Math.max(fftSize, Math.floor((total - fftSize) / frames));
  let lowE = 0;
  let midE = 0;
  let highE = 0;
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const binHz = sr / fftSize;
  for (let f = 0; f < frames && f * step + fftSize <= total; f++) {
    const offset = f * step;
    for (let k = 0; k < fftSize; k++) {
      const hann = 0.5 * (1 - Math.cos((2 * Math.PI * k) / (fftSize - 1)));
      re[k] = mono[offset + k] * hann;
      im[k] = 0;
    }
    const mag = fftInPlace(re, im);
    for (let b = 1; b < mag.length; b++) {
      const hz = b * binHz;
      const pwr = mag[b] * mag[b];
      if (hz < 250) lowE += pwr;
      else if (hz < 2500) midE += pwr;
      else highE += pwr;
    }
  }
  const totE = lowE + midE + highE || 1;
  const lowRatio = lowE / totE;
  const highRatio = highE / totE;

  const bpmRes = detectExactBpmDetailed(mono, sr);
  const keyRes = detectExactKeyDetailed(mono, sr);

  let energyLabel = 'balanced mid-energy';
  if (rms < 0.045) energyLabel = 'intimate / soft dynamics';
  else if (rms >= 0.14) energyLabel = 'punchy / high-energy';
  if (crest > 6.8 && rms >= 0.03) energyLabel += ' (dynamic build)';

  let toneLabel = 'midrange chord/vocal-forward';
  if (lowRatio > 0.55 && highRatio < 0.08) toneLabel = 'deep / bass-heavy warm';
  else if (lowRatio > 0.45) toneLabel = 'warm / low-mid rich';
  else if (highRatio > 0.22) toneLabel = 'bright / crisp top-end';

  let paceLabel = 'steady groove';
  if (bpmRes.bpm !== null) {
    if (bpmRes.bpm < 84) paceLabel = 'slow / atmospheric';
    else if (bpmRes.bpm <= 116) paceLabel = 'mid-tempo groove';
    else paceLabel = 'driving / upbeat pulse';
  }

  const parts = [
    ...(bpmRes.bpm !== null ? [`${bpmRes.bpm} BPM`] : []),
    ...(keyRes.key ? [keyRes.key] : []),
    paceLabel,
    toneLabel,
    energyLabel,
  ];

  return {
    estimatedBpm: bpmRes.bpm,
    bpmConfidence: bpmRes.confidence,
    bpmCandidates: bpmRes.candidates,
    estimatedKey: keyRes.key,
    keyConfidence: keyRes.confidence,
    vibeSummary: `${parts.join(' · ')} (${dur.toFixed(1)}s ${channels > 1 ? 'stereo' : 'mono'})`,
    durationSec: dur,
    channels,
  };
}

export interface AudioFilenameMetadata {
  rawFileName: string;
  baseName: string;
  title: string;
  bpm: number | null;
  key: string;
  mainProducer: string;
  collaborators: string[];
}

function normalizeParsedKeyToken(rawKey: string): string {
  const s = rawKey.trim();
  if (!s) return '';
  const m = s.match(/^([A-Ga-g])([#b♯♭]?)(?:\s*(maj(?:or)?|min(?:or)?|m|M))?$/);
  if (!m) return '';
  const root = m[1].toUpperCase();
  const acc = m[2] === '♯' ? '#' : m[2] === '♭' ? 'b' : m[2] || '';
  const modeRaw = (m[3] || '').trim();
  if (!modeRaw) return '';
  const modeLower = modeRaw.toLowerCase();
  if (modeLower === 'm' || modeLower.startsWith('min')) {
    return `${root}${acc}m`;
  }
  if (modeRaw === 'M' || modeLower.startsWith('maj')) {
    return `${root}${acc} maj`;
  }
  return '';
}

export function parseAudioFilenameMetadata(fileName: string): AudioFilenameMetadata {
  const rawFileName = String(fileName || '').trim();
  const baseName = rawFileName.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  if (!baseName) {
    return {
      rawFileName,
      baseName: '',
      title: '',
      bpm: null,
      key: '',
      mainProducer: '',
      collaborators: [],
    };
  }

  // Split by hyphens, underscores, whitespace, brackets, parens, commas while preserving '#' inside keys (e.g. F#m)
  const rawTokens = baseName
    .split(/[-_\s()[\],]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  let bpm: number | null = null;
  let key = '';
  let mainProducer = '';
  const collaborators: string[] = [];
  const metaTokenIndices = new Set<number>();

  // 1) Detect explicit BPM tokens: "141-bpm", "bpm-141", "141bpm", "bpm141"
  for (let i = 0; i < rawTokens.length; i++) {
    const t = rawTokens[i];
    const inlineMatch = t.match(/^(\d{2,3})bpm$/i) || t.match(/^bpm(\d{2,3})$/i);
    if (inlineMatch) {
      const val = Number(inlineMatch[1]);
      if (val >= 40 && val <= 240) {
        bpm = val;
        metaTokenIndices.add(i);
        break;
      }
    }
    if (/^bpm$/i.test(t)) {
      metaTokenIndices.add(i);
      const prevNum = i > 0 ? Number(rawTokens[i - 1]) : NaN;
      const nextNum = i + 1 < rawTokens.length ? Number(rawTokens[i + 1]) : NaN;
      if (Number.isInteger(prevNum) && prevNum >= 40 && prevNum <= 240 && /^\d{2,3}$/.test(rawTokens[i - 1])) {
        bpm = prevNum;
        metaTokenIndices.add(i - 1);
        break;
      }
      if (Number.isInteger(nextNum) && nextNum >= 40 && nextNum <= 240 && /^\d{2,3}$/.test(rawTokens[i + 1])) {
        bpm = nextNum;
        metaTokenIndices.add(i + 1);
        break;
      }
    }
  }

  // 2) Detect musical Key token(s): e.g. "F#m", "Bbmin", "C# minor", "Eb maj", "Am"
  for (let i = 0; i < rawTokens.length; i++) {
    if (metaTokenIndices.has(i)) continue;
    const t = rawTokens[i];
    if (i + 1 < rawTokens.length && /^[A-Ga-g][#b♯♭]?$/.test(t) && /^(maj(?:or)?|min(?:or)?)$/i.test(rawTokens[i + 1])) {
      const combined = normalizeParsedKeyToken(`${t} ${rawTokens[i + 1]}`);
      if (combined) {
        key = combined;
        metaTokenIndices.add(i);
        metaTokenIndices.add(i + 1);
        break;
      }
    }
    const singleKey = normalizeParsedKeyToken(t);
    if (singleKey) {
      key = singleKey;
      metaTokenIndices.add(i);
      break;
    }
  }

  // Fallback bare BPM token (e.g. "Track-141-F#m") only if numeric token >=45 && <=220 and key/prod context exists
  if (bpm === null) {
    for (let i = 1; i < rawTokens.length; i++) {
      if (metaTokenIndices.has(i)) continue;
      if (/^\d{2,3}$/.test(rawTokens[i])) {
        const val = Number(rawTokens[i]);
        if (val >= 50 && val <= 215 && (key || rawTokens.some((tok) => /^prod/i.test(tok)))) {
          bpm = val;
          metaTokenIndices.add(i);
          break;
        }
      }
    }
  }

  // 3) Detect producer after "prod" / "prod." / "produced by" / "prodby..."
  for (let i = 0; i < rawTokens.length; i++) {
    const t = rawTokens[i];
    const cleanTok = t.replace(/\.+$/g, '');
    if (/^(prod|produced)$/i.test(cleanTok)) {
      metaTokenIndices.add(i);
      let cursor = i + 1;
      if (cursor < rawTokens.length && /^by$/i.test(rawTokens[cursor])) {
        metaTokenIndices.add(cursor);
        cursor += 1;
      }
      const prodParts: string[] = [];
      for (let j = cursor; j < rawTokens.length; j++) {
        if (metaTokenIndices.has(j)) break;
        const pj = rawTokens[j];
        if (/^(feat|ft|type|beat|instrumental|master|mix|v\d+)$/i.test(pj.replace(/\.+$/, ''))) break;
        metaTokenIndices.add(j);
        if (/^(x|&|\+|feat\.?|ft\.?)$/i.test(pj)) {
          continue;
        }
        prodParts.push(pj);
      }
      if (prodParts.length > 0) {
        mainProducer = prodParts[0];
        for (let k = 1; k < prodParts.length; k++) {
          collaborators.push(prodParts[k]);
        }
      }
      break;
    }
    const attachedProdMatch = cleanTok.match(/^prod\.(.+)$/i);
    if (attachedProdMatch && attachedProdMatch[1]) {
      metaTokenIndices.add(i);
      mainProducer = attachedProdMatch[1];
      for (let j = i + 1; j < rawTokens.length; j++) {
        if (metaTokenIndices.has(j)) break;
        const pj = rawTokens[j];
        if (/^(x|&|\+)$/i.test(pj)) {
          metaTokenIndices.add(j);
          continue;
        }
        if (/^(feat|ft|type|beat|instrumental|master|mix|v\d+)$/i.test(pj)) break;
        metaTokenIndices.add(j);
        collaborators.push(pj);
      }
      break;
    }
  }

  // 4) Reconstruct clean Title from leading tokens before metadata markers
  const titleTokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    if (metaTokenIndices.has(i)) break;
    titleTokens.push(rawTokens[i]);
  }
  if (titleTokens.length === 0) {
    for (let i = 0; i < rawTokens.length; i++) {
      if (!metaTokenIndices.has(i)) {
        titleTokens.push(rawTokens[i]);
      }
    }
  }
  const title = titleTokens.join(' ').trim();

  return {
    rawFileName,
    baseName,
    title,
    bpm,
    key,
    mainProducer,
    collaborators,
  };
}

export interface WaveformPeakResult {
  peaks: number[];
  durationSec: number;
}

export interface DetailedWaveformData {
  channels: Float32Array[];
  isStereo: boolean;
  sampleRate: number;
  durationSec: number;
  overviewBars: number;
  peaksL: Float32Array;
  rmsL: Float32Array;
  peaksR?: Float32Array;
  rmsR?: Float32Array;
  lowBand: Float32Array;
  midBand: Float32Array;
  highBand: Float32Array;
  kickOnsetEnv: Float32Array;
  snareOnsetEnv: Float32Array;
  onsetRateHz: number;
  downbeatOffsetSec: number;
}

export function extractWaveformPeaksFromAudioBuffer(buffer: AudioBuffer, numBars = 240): WaveformPeakResult {
  const safeBars = Math.max(16, Math.min(1200, Math.round(numBars)));
  const totalSamples = buffer.length || 0;
  const durationSec = buffer.duration || 0;
  if (totalSamples === 0 || durationSec <= 0) {
    return { peaks: new Array(safeBars).fill(0.08), durationSec: 0 };
  }
  const channels = buffer.numberOfChannels || 1;
  const c0 = buffer.getChannelData(0);
  const c1 = channels > 1 ? buffer.getChannelData(1) : null;
  const samplesPerBar = totalSamples / safeBars;
  const peaks = new Array<number>(safeBars);
  let maxPeak = 0;

  for (let b = 0; b < safeBars; b++) {
    const start = Math.floor(b * samplesPerBar);
    const end = Math.min(totalSamples, Math.max(start + 1, Math.floor((b + 1) * samplesPerBar)));
    const stride = Math.max(1, Math.floor((end - start) / 48));
    let barMax = 0;
    let barRmsSum = 0;
    let count = 0;
    for (let i = start; i < end; i += stride) {
      const sample = c1 ? (c0[i] + c1[i]) * 0.5 : c0[i];
      const abs = Math.abs(sample);
      if (abs > barMax) barMax = abs;
      barRmsSum += sample * sample;
      count += 1;
    }
    const rms = count > 0 ? Math.sqrt(barRmsSum / count) : 0;
    // Blend true peak (75%) + RMS density (25%) just like BeatStars waveform visualizers
    const blended = barMax * 0.75 + rms * 0.25;
    peaks[b] = blended;
    if (blended > maxPeak) maxPeak = blended;
  }

  const norm = maxPeak > 1e-4 ? 1 / maxPeak : 1;
  for (let b = 0; b < safeBars; b++) {
    peaks[b] = Math.max(0.04, Math.min(1, peaks[b] * norm));
  }
  return { peaks, durationSec };
}

export async function extractWaveformPeaksFromFile(file: File | Blob, numBars = 360): Promise<WaveformPeakResult> {
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioCtx) {
    return { peaks: [], durationSec: 0 };
  }
  let ctx: AudioContext | null = null;
  try {
    const buf = await file.arrayBuffer();
    ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(buf);
    return extractWaveformPeaksFromAudioBuffer(decoded, numBars);
  } catch {
    return { peaks: [], durationSec: 0 };
  } finally {
    if (ctx && typeof ctx.close === 'function') {
      ctx.close().catch(() => {});
    }
  }
}

export function analyzeAudioBufferDsp(
  decoded: AudioBuffer | null,
  file: { name: string }
): FullAudioDspAnalysis {
  if (!decoded) {
    return {
      estimatedBpm: null,
      bpmConfidence: 0,
      bpmCandidates: [],
      estimatedKey: '',
      keyConfidence: 0,
      vibeSummary: `Uploaded reference (${file.name})`,
      durationSec: 0,
      channels: 1,
    };
  }
  const sr = decoded.sampleRate || 44100;
  const channels = decoded.numberOfChannels || 1;
  const total = decoded.length || 0;
  const dur = decoded.duration || total / Math.max(1, sr);
  if (total < 1024) {
    return {
      estimatedBpm: null,
      bpmConfidence: 0,
      bpmCandidates: [],
      estimatedKey: '',
      keyConfidence: 0,
      vibeSummary: `Uploaded audio (${dur.toFixed(1)}s)`,
      durationSec: dur,
      channels,
    };
  }
  // Downsample up to 90s at <=22.05kHz (max ~8MB) instead of cloning full 48kHz stereo track into RAM
  const stride = sr >= 40000 ? 2 : 1;
  const workSr = sr / stride;
  const maxWorkSamples = Math.min(Math.floor(total / stride), Math.round(workSr * 90));
  const mono = new Float32Array(maxWorkSamples);
  const c0 = decoded.getChannelData(0);
  const c1 = channels > 1 ? decoded.getChannelData(1) : null;
  if (stride === 1) {
    if (c1) {
      for (let i = 0; i < maxWorkSamples; i++) mono[i] = 0.5 * (c0[i] + c1[i]);
    } else {
      mono.set(c0.subarray(0, maxWorkSamples));
    }
  } else if (c1) {
    for (let i = 0; i < maxWorkSamples; i++) {
      const idx = i * stride;
      mono[i] = 0.5 * (c0[idx] + c1[idx]);
    }
  } else {
    for (let i = 0; i < maxWorkSamples; i++) {
      mono[i] = c0[i * stride];
    }
  }
  return analyzeMonoAudioDsp(mono, workSr, channels, dur);
}

function buildOnsetEnvelopesForGrid(
  c0: Float32Array,
  c1: Float32Array | null,
  sr: number
): { kickOnsetEnv: Float32Array; snareOnsetEnv: Float32Array; onsetRateHz: number } {
  const empty = {
    kickOnsetEnv: new Float32Array(0),
    snareOnsetEnv: new Float32Array(0),
    onsetRateHz: 200,
  };
  const totalSamples = c0?.length || 0;
  if (totalSamples < 2048 || sr <= 0) return empty;

  const ds = sr >= 36000 ? 2 : 1;
  const workSr = sr / ds;
  // Analyze up to the first 90s so Bar 1 phase reflects the actual intro/first drop without full-track copy
  const maxWorkSamples = Math.min(Math.floor(totalSamples / ds), Math.round(workSr * 90));
  const work = new Float32Array(maxWorkSamples);
  if (ds === 1) {
    if (c1) {
      for (let i = 0; i < maxWorkSamples; i++) work[i] = 0.5 * (c0[i] + c1[i]);
    } else {
      work.set(c0.subarray(0, maxWorkSamples));
    }
  } else if (c1) {
    for (let i = 0; i < maxWorkSamples; i++) {
      const idx0 = i * 2;
      const idx1 = Math.min(totalSamples - 1, idx0 + 1);
      work[i] = 0.25 * (c0[idx0] + c0[idx1] + c1[idx0] + c1[idx1]);
    }
  } else {
    for (let i = 0; i < maxWorkSamples; i++) {
      const idx0 = i * 2;
      const idx1 = Math.min(totalSamples - 1, idx0 + 1);
      work[i] = 0.5 * (c0[idx0] + c0[idx1]);
    }
  }

  const fftSize = 1024;
  const hop = Math.max(80, Math.round(workSr * 0.005)); // ~5ms (200 Hz)
  const onsetRateHz = workSr / hop;
  const nFrames = Math.floor((maxWorkSamples - fftSize) / hop);
  if (nFrames < 32) return empty;

  const hann = new Float32Array(fftSize);
  for (let k = 0; k < fftSize; k++) {
    hann[k] = 0.5 * (1 - Math.cos((2 * Math.PI * k) / (fftSize - 1)));
  }
  const binHz = workSr / fftSize;
  const bKickEnd = Math.min((fftSize >> 1) - 1, Math.max(2, Math.round(165 / binHz)));
  const bSnareLo = Math.max(bKickEnd + 1, Math.round(180 / binHz));
  const bSnareHi = Math.min((fftSize >> 1) - 1, Math.round(3200 / binHz));

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const prevLog = new Float32Array(bSnareHi + 1);
  const rawKick = new Float32Array(nFrames);
  const rawSnare = new Float32Array(nFrames);

  for (let f = 0; f < nFrames; f++) {
    const start = f * hop;
    for (let k = 0; k < fftSize; k++) {
      re[k] = work[start + k] * hann[k];
      im[k] = 0;
    }
    const mag = fftInPlace(re, im);
    let dk = 0;
    let dsn = 0;
    for (let b = 1; b <= bSnareHi; b++) {
      const lm = Math.log1p(25 * mag[b]);
      const diff = lm - prevLog[b];
      prevLog[b] = lm;
      if (f === 0 || diff <= 0) continue;
      if (b <= bKickEnd) dk += diff;
      else if (b >= bSnareLo) dsn += diff;
    }
    rawKick[f] = dk;
    rawSnare[f] = dsn;
  }

  const whitenAndNorm = (arr: Float32Array): Float32Array => {
    const out = new Float32Array(nFrames);
    const win = Math.max(10, Math.round(onsetRateHz * 0.12));
    let maxVal = 1e-6;
    for (let t = 0; t < nFrames; t++) {
      const lo = Math.max(0, t - win);
      const hi = Math.min(nFrames, t + win + 1);
      let mean = 0;
      for (let k = lo; k < hi; k++) mean += arr[k];
      const v = Math.max(0, arr[t] - (mean / (hi - lo)) * 1.05);
      out[t] = v;
      if (v > maxVal) maxVal = v;
    }
    for (let t = 0; t < nFrames; t++) out[t] /= maxVal;
    return out;
  };

  return {
    kickOnsetEnv: whitenAndNorm(rawKick),
    snareOnsetEnv: whitenAndNorm(rawSnare),
    onsetRateHz,
  };
}

/**
 * Aligns Beat 1 of Bar 1 (downbeatOffsetSec in [0, barSec)) to real kick (beats 1 & 3)
 * and snare/clap (beats 2 & 4) transients at sub-5ms accuracy for any active BPM.
 */
export function computeBpmGridOriginFromOnsets(
  kickOnsetEnv: Float32Array,
  snareOnsetEnv: Float32Array,
  onsetRateHz: number,
  bpm: number,
  durationSec: number
): number {
  const nFrames = Math.min(kickOnsetEnv.length, snareOnsetEnv.length);
  if (nFrames < 16 || !Number.isFinite(onsetRateHz) || onsetRateHz <= 0 || !Number.isFinite(bpm) || bpm <= 0) {
    return 0;
  }

  const beatSec = 60 / bpm;
  const barSec = 4 * beatSec;
  const maxEnvSec = nFrames / onsetRateHz;
  const effectiveDur = Math.min(maxEnvSec, Math.max(beatSec, durationSec || maxEnvSec));
  if (effectiveDur < beatSec) return 0;

  const sampleEnvPeak = (env: Float32Array, tSec: number, radiusFrames = 1.6): number => {
    const center = tSec * onsetRateHz;
    if (center < 0 || center >= nFrames - 1) return 0;
    const i0 = Math.max(0, Math.floor(center - radiusFrames));
    const i1 = Math.min(nFrames - 1, Math.ceil(center + radiusFrames));
    let best = 0;
    for (let idx = i0; idx <= i1; idx++) {
      const dist = Math.abs(idx - center);
      const w = Math.exp(-0.5 * (dist / 0.85) * (dist / 0.85));
      const val = env[idx] * w;
      if (val > best) best = val;
    }
    return best;
  };

  // Detect first real musical onset (skip pure digital silence / encoder padding at t=0)
  let firstAudioSec = 0;
  for (let i = 0; i < nFrames; i++) {
    if (kickOnsetEnv[i] > 0.14 || snareOnsetEnv[i] > 0.18) {
      firstAudioSec = i / onsetRateHz;
      break;
    }
  }

  const stepSec = Math.max(0.004, Math.min(0.008, barSec / 360));
  const numCandidates = Math.max(32, Math.floor(barSec / stepSec));
  let bestPhi = 0;
  let bestScore = -1;

  for (let c = 0; c < numCandidates; c++) {
    const phi = (c / numCandidates) * barSec;
    let totalScore = 0;
    let barCount = 0;
    for (let barStart = phi; barStart < effectiveDur - 0.1 * beatSec; barStart += barSec) {
      const k1 = sampleEnvPeak(kickOnsetEnv, barStart, 1.8);
      const s2 = sampleEnvPeak(snareOnsetEnv, barStart + beatSec, 1.8);
      const k3 = sampleEnvPeak(kickOnsetEnv, barStart + 2 * beatSec, 1.8);
      const s4 = sampleEnvPeak(snareOnsetEnv, barStart + 3 * beatSec, 1.8);
      const any1 = Math.max(k1, 0.45 * sampleEnvPeak(snareOnsetEnv, barStart, 1.5));
      const any2 = Math.max(s2, 0.45 * sampleEnvPeak(kickOnsetEnv, barStart + beatSec, 1.5));
      const any3 = Math.max(k3, 0.45 * sampleEnvPeak(snareOnsetEnv, barStart + 2 * beatSec, 1.5));
      const any4 = Math.max(s4, 0.45 * sampleEnvPeak(kickOnsetEnv, barStart + 3 * beatSec, 1.5));
      // Beat 1 gets slightly stronger weight than Beat 3 to disambiguate half-bar swaps
      const phraseBoost = barCount % 4 === 0 ? 1.18 : 1.0;
      totalScore += phraseBoost * (1.42 * any1 + 1.15 * any2 + 1.05 * any3 + 1.15 * any4);
      barCount++;
    }
    if (barCount === 0) continue;
    let avg = totalScore / barCount;
    // Slight preference for matching early intro downbeat after digital pre-roll
    const distFromFirst = Math.abs(((phi - (firstAudioSec % barSec) + barSec) % barSec));
    if (distFromFirst < 0.035 || barSec - distFromFirst < 0.035) {
      avg *= 1.04;
    }
    if (avg > bestScore) {
      bestScore = avg;
      bestPhi = phi;
    }
  }

  // Refine bestPhi to the exact local transient peak across the first few matching bars (±20ms window)
  const fineRadiusSec = 0.02;
  const fineSteps = 21;
  let refinedPhi = bestPhi;
  let refinedBest = -1;
  for (let s = 0; s < fineSteps; s++) {
    const delta = -fineRadiusSec + (2 * fineRadiusSec * s) / (fineSteps - 1);
    const cand = ((bestPhi + delta) % barSec + barSec) % barSec;
    let sum = 0;
    let bars = 0;
    for (let barStart = cand; barStart < effectiveDur; barStart += barSec) {
      sum +=
        sampleEnvPeak(kickOnsetEnv, barStart, 1.0) +
        0.7 * sampleEnvPeak(snareOnsetEnv, barStart + beatSec, 1.0) +
        0.7 * sampleEnvPeak(kickOnsetEnv, barStart + 2 * beatSec, 1.0) +
        0.7 * sampleEnvPeak(snareOnsetEnv, barStart + 3 * beatSec, 1.0);
      bars++;
    }
    if (bars > 0 && sum / bars > refinedBest) {
      refinedBest = sum / bars;
      refinedPhi = cand;
    }
  }

  // Fold tiny offsets very close to 0 or barSec cleanly
  if (refinedPhi < 0.008 || barSec - refinedPhi < 0.008) {
    return 0;
  }
  return Number(refinedPhi.toFixed(4));
}

export function extractDetailedWaveformFromAudioBuffer(
  buffer: AudioBuffer,
  overviewBars = 480,
  bpmHint?: number | null,
  options?: { skipOnsetGrid?: boolean; liteWaveform?: boolean; maxChannelSamples?: number }
): DetailedWaveformData {
  const safeBars = Math.max(64, Math.min(1200, Math.round(overviewBars)));
  const totalSamples = buffer.length || 0;
  let sampleRate = buffer.sampleRate || 44100;
  const durationSec = buffer.duration || 0;
  const rawChanCount = buffer.numberOfChannels || 1;
  const isStereo = rawChanCount >= 2;
  const src0 = totalSamples > 0 ? buffer.getChannelData(0) : new Float32Array(0);
  const src1 = isStereo && totalSamples > 0 ? buffer.getChannelData(Math.min(1, rawChanCount - 1)) : null;

  const peaksL = new Float32Array(safeBars);
  const rmsL = new Float32Array(safeBars);
  const peaksR = isStereo ? new Float32Array(safeBars) : undefined;
  const rmsR = isStereo ? new Float32Array(safeBars) : undefined;
  const lowBand = new Float32Array(safeBars);
  const midBand = new Float32Array(safeBars);
  const highBand = new Float32Array(safeBars);

  if (totalSamples === 0 || durationSec <= 0) {
    return {
      channels: [],
      isStereo,
      sampleRate,
      durationSec: 0,
      overviewBars: safeBars,
      peaksL,
      rmsL,
      peaksR,
      rmsR,
      lowBand,
      midBand,
      highBand,
      kickOnsetEnv: new Float32Array(0),
      snareOnsetEnv: new Float32Array(0),
      onsetRateHz: 200,
      downbeatOffsetSec: 0,
    };
  }

  const samplesPerBar = totalSamples / safeBars;

  // Normalize globally relative to peak amplitude so quiet & mastered tracks both look Pro Tools / BeatStars accurate
  let globalPeak = 1e-4;
  for (let i = 0; i < totalSamples; i += Math.max(1, Math.floor(totalSamples / 20000))) {
    const a0 = Math.abs(src0[i]);
    if (a0 > globalPeak) globalPeak = a0;
    if (src1) {
      const a1 = Math.abs(src1[i]);
      if (a1 > globalPeak) globalPeak = a1;
    }
  }

  // Simple 1-pole crossover (~180Hz lowpass & ~3800Hz highpass approximation) for kick/snare/hi-hat energy summary per overview bar
  const alphaLow = Math.min(0.5, (2 * Math.PI * 180) / sampleRate);
  let lpPrev = 0;
  let hpPrevOut = 0;
  let hpPrevIn = 0;
  const alphaHigh = Math.max(0.4, 1 / (1 + (2 * Math.PI * 3600) / sampleRate));

  let maxLow = 1e-6;
  let maxMid = 1e-6;
  let maxHigh = 1e-6;

  for (let b = 0; b < safeBars; b++) {
    const start = Math.floor(b * samplesPerBar);
    const end = Math.min(totalSamples, Math.max(start + 1, Math.floor((b + 1) * samplesPerBar)));
    const span = end - start;
    const stride = Math.max(1, Math.floor(span / 128));

    let pkL = 0;
    let sqL = 0;
    let pkR = 0;
    let sqR = 0;
    let eLow = 0;
    let eMid = 0;
    let eHigh = 0;
    let cnt = 0;

    for (let i = start; i < end; i += stride) {
      const s0 = src0[i];
      const a0 = Math.abs(s0);
      if (a0 > pkL) pkL = a0;
      sqL += s0 * s0;

      if (src1) {
        const s1 = src1[i];
        const a1 = Math.abs(s1);
        if (a1 > pkR) pkR = a1;
        sqR += s1 * s1;
      }

      const monoS = src1 ? 0.5 * (s0 + src1[i]) : s0;
      lpPrev = lpPrev + alphaLow * (monoS - lpPrev);
      const hpOut = alphaHigh * (hpPrevOut + monoS - hpPrevIn);
      hpPrevIn = monoS;
      hpPrevOut = hpOut;
      const midOut = monoS - lpPrev - hpOut;
      eLow += lpPrev * lpPrev;
      eMid += midOut * midOut;
      eHigh += hpOut * hpOut;
      cnt++;
    }

    const invNorm = 1 / globalPeak;
    peaksL[b] = Math.min(1, pkL * invNorm);
    rmsL[b] = Math.min(1, Math.sqrt(sqL / Math.max(1, cnt)) * invNorm);
    if (peaksR && rmsR) {
      peaksR[b] = Math.min(1, pkR * invNorm);
      rmsR[b] = Math.min(1, Math.sqrt(sqR / Math.max(1, cnt)) * invNorm);
    }

    lowBand[b] = Math.sqrt(eLow / Math.max(1, cnt));
    midBand[b] = Math.sqrt(eMid / Math.max(1, cnt));
    highBand[b] = Math.sqrt(eHigh / Math.max(1, cnt));
    if (lowBand[b] > maxLow) maxLow = lowBand[b];
    if (midBand[b] > maxMid) maxMid = midBand[b];
    if (highBand[b] > maxHigh) maxHigh = highBand[b];
  }

  for (let b = 0; b < safeBars; b++) {
    lowBand[b] = Math.min(1, lowBand[b] / maxLow);
    midBand[b] = Math.min(1, midBand[b] / maxMid);
    highBand[b] = Math.min(1, highBand[b] / maxHigh);
  }

  const emptyEnv = new Float32Array(0) as Float32Array;
  let kickOnsetEnv: Float32Array = emptyEnv;
  let snareOnsetEnv: Float32Array = emptyEnv;
  let onsetRateHz = 200;
  let downbeatOffsetSec = 0;

  if (!options?.skipOnsetGrid) {
    const envRes = buildOnsetEnvelopesForGrid(src0, src1, sampleRate);
    kickOnsetEnv = envRes.kickOnsetEnv;
    snareOnsetEnv = envRes.snareOnsetEnv;
    onsetRateHz = envRes.onsetRateHz;
    downbeatOffsetSec =
      bpmHint && Number.isFinite(bpmHint) && bpmHint > 0
        ? computeBpmGridOriginFromOnsets(kickOnsetEnv, snareOnsetEnv, onsetRateHz, bpmHint, durationSec)
        : 0;
  }

  // Clone raw PCM channels only when needed (skip on liteWaveform or decimate cleanly when exceedingly huge for mobile RAM safety)
  const channels: Float32Array[] = [];
  if (!options?.liteWaveform) {
    const maxCap = Math.max(65536, options?.maxChannelSamples ?? 16_000_000);
    const chanStride = totalSamples > maxCap ? Math.ceil(totalSamples / maxCap) : 1;
    if (chanStride <= 1) {
      channels.push(new Float32Array(src0));
      if (src1) channels.push(new Float32Array(src1));
    } else {
      const outLen = Math.floor(totalSamples / chanStride);
      const d0 = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) d0[i] = src0[i * chanStride];
      channels.push(d0);
      if (src1) {
        const d1 = new Float32Array(outLen);
        for (let i = 0; i < outLen; i++) d1[i] = src1[i * chanStride];
        channels.push(d1);
      }
      sampleRate = sampleRate / chanStride;
    }
  }

  return {
    channels,
    isStereo,
    sampleRate,
    durationSec,
    overviewBars: safeBars,
    peaksL,
    rmsL,
    peaksR,
    rmsR,
    lowBand,
    midBand,
    highBand,
    kickOnsetEnv,
    snareOnsetEnv,
    onsetRateHz,
    downbeatOffsetSec,
  };
}

export async function extractDetailedWaveformFromFile(
  file: File | Blob,
  overviewBars = 480,
  bpmHint?: number | null,
  options?: { skipOnsetGrid?: boolean }
): Promise<DetailedWaveformData | null> {
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioCtx) return null;
  let ctx: AudioContext | null = null;
  try {
    const buf = await file.arrayBuffer();
    ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(buf);
    return extractDetailedWaveformFromAudioBuffer(decoded, overviewBars, bpmHint, options);
  } catch {
    return null;
  } finally {
    if (ctx && typeof ctx.close === 'function') {
      ctx.close().catch(() => {});
    }
  }
}

export type BpmGridDivision = '1/2' | '1/4' | '1/8' | '1/16' | '1/32' | '1/64';

export const BPM_GRID_DIVISIONS: BpmGridDivision[] = ['1/2', '1/4', '1/8', '1/16', '1/32', '1/64'];

const GRID_DENOM_MAP: Record<BpmGridDivision, number> = {
  '1/2': 2,
  '1/4': 4,
  '1/8': 8,
  '1/16': 16,
  '1/32': 32,
  '1/64': 64,
};

export function getGridStepSec(bpm: number, division: BpmGridDivision): number {
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  const denom = GRID_DENOM_MAP[division] || 4;
  // 4/4 time: 1 bar = 4 beats = 240 / bpm seconds; 1/denom of a bar = 240 / (bpm * denom)
  return 240 / (safeBpm * denom);
}

export function snapTimeToBpmGrid(
  timeSec: number,
  durationSec: number,
  bpm: number,
  division: BpmGridDivision,
  gridOriginSec = 0
): number {
  const maxDur = Math.max(0, Number(durationSec) || 0);
  const clamped = Math.max(0, Math.min(maxDur || timeSec, Number(timeSec) || 0));
  if (!Number.isFinite(bpm) || bpm <= 0) return clamped;
  const step = getGridStepSec(bpm, division);
  if (!Number.isFinite(step) || step <= 0) return clamped;
  const origin = Number.isFinite(gridOriginSec) ? gridOriginSec : 0;
  const k = Math.round((clamped - origin) / step);
  const snapped = origin + k * step;
  return Math.max(0, Math.min(maxDur > 0 ? maxDur : snapped, Number(snapped.toFixed(5))));
}

export interface BpmGridLine {
  timeSec: number;
  isBar: boolean;
  isBeat: boolean;
  barNumber: number;
  beatNumber: number;
}

export function computeBpmGridLines(
  durationSec: number,
  bpm: number,
  division: BpmGridDivision,
  maxRenderLines = 480,
  viewStartSec = 0,
  viewEndSec?: number,
  gridOriginSec = 0
): BpmGridLine[] {
  if (!Number.isFinite(durationSec) || durationSec <= 0 || !Number.isFinite(bpm) || bpm <= 0) {
    return [];
  }
  const denom = GRID_DENOM_MAP[division] || 4;
  const step = getGridStepSec(bpm, division);
  const vStart = Math.max(0, Number.isFinite(viewStartSec) ? viewStartSec : 0);
  const vEnd = Math.min(durationSec, viewEndSec !== undefined && Number.isFinite(viewEndSec) ? viewEndSec : durationSec);
  if (vEnd <= vStart) return [];

  const origin = Number.isFinite(gridOriginSec) ? gridOriginSec : 0;
  const kMin = Math.ceil((vStart - origin) / step - 1e-7);
  const kMax = Math.floor((vEnd - origin) / step + 1e-7);
  const totalVisible = Math.max(0, kMax - kMin + 1);
  const stride = totalVisible > maxRenderLines ? Math.ceil(totalVisible / maxRenderLines) : 1;
  const beatStep = Math.max(1, denom / 4);
  const lines: BpmGridLine[] = [];

  for (let k = kMin; k <= kMax; k++) {
    const t = origin + k * step;
    if (t < -1e-6 || t > durationSec + 1e-6) continue;
    const clampedT = Math.max(0, Math.min(durationSec, t));
    const modBar = ((k % denom) + denom) % denom;
    const isBar = modBar === 0;
    const isBeat = !isBar && modBar % beatStep === 0;
    if (stride > 1 && !isBar && !isBeat && (k - kMin) % stride !== 0) {
      continue;
    }
    const barRaw = Math.floor(k / denom);
    const barNumber = barRaw >= 0 ? barRaw + 1 : barRaw;
    const beatNumber = Math.floor((modBar * 4) / denom) + 1;
    lines.push({
      timeSec: clampedT,
      isBar,
      isBeat,
      barNumber,
      beatNumber,
    });
  }
  return lines;
}

export interface BarBeatCoordinate {
  barNumber: number;
  beatNumber: number;
  subdivisionFraction: number;
  totalBeatsFromOrigin: number;
}

export function computeBarBeatCoordinate(
  timeSec: number,
  bpm: number,
  gridOriginSec = 0
): BarBeatCoordinate | null {
  if (!Number.isFinite(timeSec) || !Number.isFinite(bpm) || bpm <= 0) return null;
  const origin = Number.isFinite(gridOriginSec) ? gridOriginSec : 0;
  const beatSec = 60 / bpm;
  const totalBeats = (timeSec - origin) / beatSec;
  const snappedQuarter = Math.round(totalBeats * 4) / 4;
  const flooredBeat = Math.floor(snappedQuarter + 1e-6);
  const barRaw = Math.floor(flooredBeat / 4);
  const barNumber = barRaw >= 0 ? barRaw + 1 : barRaw;
  const beatInBar = (((flooredBeat % 4) + 4) % 4) + 1;
  const subFrac = Number((snappedQuarter - flooredBeat).toFixed(2));
  return {
    barNumber,
    beatNumber: beatInBar,
    subdivisionFraction: subFrac,
    totalBeatsFromOrigin: Number(totalBeats.toFixed(3)),
  };
}

export function formatBarBeatLabel(
  timeSec: number,
  bpm: number,
  gridOriginSec = 0
): string {
  const coord = computeBarBeatCoordinate(timeSec, bpm, gridOriginSec);
  if (!coord) return '';
  if (Math.abs(coord.subdivisionFraction) >= 0.12) {
    const pct = Math.round(coord.subdivisionFraction * 100);
    return `Bar ${coord.barNumber} | Beat ${coord.beatNumber}+${pct}%`;
  }
  return `Bar ${coord.barNumber} | Beat ${coord.beatNumber}`;
}

export function summarizeWaveformContour(
  waveformData: DetailedWaveformData | null,
  durationSec: number,
  bpm: number | null,
  gridOriginSec = 0
): string {
  if (!waveformData || !waveformData.overviewBars || waveformData.durationSec <= 0) {
    return '';
  }
  const dur = Math.max(0.1, durationSec || waveformData.durationSec);
  const nBars = waveformData.overviewBars;
  const slices = Math.min(16, Math.max(4, Math.round(dur / 10)));
  const fmt = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  };
  const parts: string[] = [];
  for (let i = 0; i < slices; i++) {
    const idx0 = Math.floor((i / slices) * nBars);
    const idx1 = Math.max(idx0 + 1, Math.floor(((i + 1) / slices) * nBars));
    let pkSum = 0;
    let lowSum = 0;
    let hiSum = 0;
    let cnt = 0;
    for (let k = idx0; k < idx1 && k < nBars; k++) {
      const pk = waveformData.peaksR
        ? Math.max(waveformData.peaksL[k] || 0, waveformData.peaksR[k] || 0)
        : waveformData.peaksL[k] || 0;
      pkSum += pk;
      lowSum += waveformData.lowBand[k] || 0;
      hiSum += waveformData.highBand[k] || 0;
      cnt++;
    }
    const avgPk = cnt ? pkSum / cnt : 0;
    const avgLow = cnt ? lowSum / cnt : 0;
    const avgHi = cnt ? hiSum / cnt : 0;
    const tMid = ((i + 0.5) / slices) * dur;
    const tStart = (i / slices) * dur;
    const tEnd = ((i + 1) / slices) * dur;
    const levelTag =
      avgPk < 0.12 ? 'quiet/intro' : avgPk < 0.38 ? 'sparse/verse' : avgPk < 0.68 ? 'groove/build' : 'full/drop';
    const drumTag = avgLow > 0.55 && avgHi > 0.45 ? 'drums+bass' : avgLow > 0.5 ? 'sub/kick' : avgHi > 0.45 ? 'hats/top' : 'melodic';
    const barTag = bpm && bpm > 0 ? ` (${formatBarBeatLabel(tMid, bpm, gridOriginSec)})` : '';
    parts.push(`${fmt(tStart)}-${fmt(tEnd)}${barTag}: ${levelTag}/${drumTag}`);
  }
  return `${waveformData.isStereo ? 'Stereo' : 'Mono'} ${waveformData.sampleRate}Hz · ` + parts.join(' | ');
}




