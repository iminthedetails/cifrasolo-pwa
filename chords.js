/*
 * Acordes Acústicos — motor determinístico de DSP e lógica.
 * Sem DOM, sem dependências externas.
 * Funciona no navegador (window.Chords) e em Node (module.exports),
 * o que permite testar o motor isoladamente.
 */
(function (global) {
  "use strict";

  var NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
  var MATCH_THRESHOLD = 0.62;
  var DEFAULT_MIN_DB = -68;
  var SEVENTH_PENALTY = 0.05;
  var MIN_ROOT_ENERGY = 0.30;
  var MIN_SEVENTH_ENERGY = 0.26;

  function normalizeL2(vector) {
    var sum = 0;
    var i;
    for (i = 0; i < vector.length; i++) sum += vector[i] * vector[i];
    var norm = Math.sqrt(sum);
    var out = new Array(vector.length);
    if (!norm || !isFinite(norm)) {
      for (i = 0; i < vector.length; i++) out[i] = 0;
      return out;
    }
    for (i = 0; i < vector.length; i++) out[i] = vector[i] / norm;
    return out;
  }

  function buildTemplates() {
    var templates = [];
    var triadWeights = [1.0, 0.8, 0.9];
    var triadQualities = [
      { suffix: "", intervals: [0, 4, 7] },
      { suffix: "m", intervals: [0, 3, 7] }
    ];
    var seventhWeights = [1.0, 0.8, 0.85, 0.7];
    var seventhQualities = [
      { suffix: "7", intervals: [0, 4, 7, 10] },
      { suffix: "m7", intervals: [0, 3, 7, 10] }
    ];
    for (var root = 0; root < 12; root++) {
      for (var q = 0; q < triadQualities.length; q++) {
        var triadVector = new Array(12).fill(0);
        for (var k = 0; k < 3; k++) {
          triadVector[(root + triadQualities[q].intervals[k]) % 12] = triadWeights[k];
        }
        templates.push({
          chord: NOTE_NAMES[root] + triadQualities[q].suffix,
          type: "triad",
          root: root,
          seventh: -1,
          minor: q === 1,
          vector: normalizeL2(triadVector)
        });
      }
      for (var s = 0; s < seventhQualities.length; s++) {
        var seventhVector = new Array(12).fill(0);
        for (var j = 0; j < 4; j++) {
          seventhVector[(root + seventhQualities[s].intervals[j]) % 12] = seventhWeights[j];
        }
        templates.push({
          chord: NOTE_NAMES[root] + seventhQualities[s].suffix,
          type: "seventh",
          root: root,
          seventh: (root + 10) % 12,
          minor: s === 1,
          vector: normalizeL2(seventhVector)
        });
      }
    }
    return templates;
  }

  var TEMPLATES = buildTemplates();

  function frequencyToPitchClass(freq) {
    var midi = 69 + 12 * (Math.log(freq / 440) / Math.LN2);
    var rounded = Math.round(midi);
    return ((rounded % 12) + 12) % 12;
  }

  /*
   * magnitudes: magnitudes lineares por bin (comprimento fftSize/2 ou maior).
   * Mapeia 65–1200 Hz para 12 classes de altura. Abaixo de 260 Hz o peso
   * 1.35 reforça o baixo e reduz confusão entre relativas (C/Am, G/Em).
   * A raiz quadrada comprime harmônicos fortes sem apagar a fundamental.
   */
  function spectrumToChroma(magnitudes, sampleRate, fftSize) {
    var chroma = new Array(12).fill(0);
    if (!magnitudes || !sampleRate || !fftSize) return chroma;
    var binHz = sampleRate / fftSize;
    var minBin = Math.max(1, Math.ceil(65 / binHz));
    var maxBin = Math.min(magnitudes.length - 1, Math.floor(1200 / binHz));
    for (var bin = minBin; bin <= maxBin; bin++) {
      var magnitude = magnitudes[bin];
      if (!isFinite(magnitude) || magnitude <= 0) continue;
      var freq = bin * binHz;
      var weight = freq < 260 ? 1.35 : 1.0;
      chroma[frequencyToPitchClass(freq)] += Math.sqrt(magnitude) * weight;
    }
    return normalizeL2(chroma);
  }

  function matchChord(chroma, includeSevenths) {
    if (!chroma || chroma.length !== 12) {
      return { chord: "N", confidence: 0, margin: 0 };
    }
    var withSevenths = includeSevenths === true;
    var norm = normalizeL2(Array.prototype.slice.call(chroma));
    var best = null;
    var secondScore = 0;
    for (var i = 0; i < TEMPLATES.length; i++) {
      var tpl = TEMPLATES[i];
      if (tpl.type === "seventh") {
        if (!withSevenths) continue;
        if (norm[tpl.root] < MIN_ROOT_ENERGY || norm[tpl.seventh] < MIN_SEVENTH_ENERGY) {
          continue;
        }
      }
      var dot = 0;
      for (var pc = 0; pc < 12; pc++) dot += norm[pc] * tpl.vector[pc];
      var adjusted = tpl.type === "seventh" ? dot - SEVENTH_PENALTY : dot;
      if (!best || adjusted > best.score) {
        if (best) secondScore = Math.max(secondScore, best.score);
        best = { chord: tpl.chord, score: adjusted };
      } else if (adjusted > secondScore) {
        secondScore = adjusted;
      }
    }
    if (!best || best.score < MATCH_THRESHOLD) {
      return { chord: "N", confidence: 0, margin: 0 };
    }
    return {
      chord: best.chord,
      confidence: Math.max(0, Math.min(1, best.score)),
      margin: Math.max(0, best.score - secondScore)
    };
  }

  /*
   * dbArray: Float32Array de AnalyserNode.getFloatFrequencyData.
   * Noise gate: bins abaixo de minDb são zerados e o pico na faixa útil
   * precisa superar minDb + 8 dB, senão é silêncio/ruído de fundo.
   */
  function detectLiveChord(dbArray, sampleRate, fftSize, minDb, includeSevenths) {
    var gate = typeof minDb === "number" && isFinite(minDb) ? minDb : DEFAULT_MIN_DB;
    var silent = { chord: "N", confidence: 0, margin: 0 };
    if (!dbArray || !sampleRate || !fftSize) return silent;
    var binHz = sampleRate / fftSize;
    var minBin = Math.max(1, Math.ceil(65 / binHz));
    var maxBin = Math.min(dbArray.length - 1, Math.floor(1200 / binHz));
    var peakDb = -Infinity;
    var bin;
    for (bin = minBin; bin <= maxBin; bin++) {
      if (isFinite(dbArray[bin]) && dbArray[bin] > peakDb) peakDb = dbArray[bin];
    }
    if (peakDb < gate + 8) return silent;

    var magnitudes = new Float32Array(dbArray.length);
    for (bin = minBin; bin <= maxBin; bin++) {
      var db = dbArray[bin];
      if (isFinite(db) && db > gate) {
        magnitudes[bin] = Math.pow(10, db / 20);
      }
    }
    return matchChord(
      spectrumToChroma(magnitudes, sampleRate, fftSize),
      includeSevenths === true
    );
  }

  /* FFT Radix-2 iterativa (Cooley–Tukey), janela de Hann. */
  function fftMagnitudes(frame) {
    if (!frame || !frame.length) return new Float32Array(0);
    var n = 1;
    while (n < frame.length) n <<= 1;
    var real = new Float64Array(n);
    var imag = new Float64Array(n);
    var i;
    for (i = 0; i < frame.length; i++) {
      var windowValue = frame.length > 1
        ? 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frame.length - 1))
        : 1;
      real[i] = (isFinite(frame[i]) ? frame[i] : 0) * windowValue;
    }
    // Bit-reversal permutation.
    var j = 0;
    for (i = 1; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        var tmpR = real[i]; real[i] = real[j]; real[j] = tmpR;
        var tmpI = imag[i]; imag[i] = imag[j]; imag[j] = tmpI;
      }
    }
    for (var size = 2; size <= n; size <<= 1) {
      var half = size >> 1;
      var angleStep = (-2 * Math.PI) / size;
      for (var start = 0; start < n; start += size) {
        for (var k = 0; k < half; k++) {
          var angle = angleStep * k;
          var wr = Math.cos(angle);
          var wi = Math.sin(angle);
          var even = start + k;
          var odd = even + half;
          var orr = real[odd] * wr - imag[odd] * wi;
          var ori = real[odd] * wi + imag[odd] * wr;
          real[odd] = real[even] - orr;
          imag[odd] = imag[even] - ori;
          real[even] += orr;
          imag[even] += ori;
        }
      }
    }
    var magnitudes = new Float32Array(n / 2);
    for (i = 0; i < n / 2; i++) {
      magnitudes[i] = Math.sqrt(real[i] * real[i] + imag[i] * imag[i]) / n;
    }
    return magnitudes;
  }

  function mixToMono(audioBuffer) {
    var channels = Math.max(1, audioBuffer.numberOfChannels || 1);
    var length = audioBuffer.length || 0;
    var mono = new Float32Array(length);
    for (var ch = 0; ch < channels; ch++) {
      var data = audioBuffer.getChannelData(ch);
      for (var i = 0; i < length; i++) mono[i] += data[i] / channels;
    }
    return mono;
  }

  /* Decimação simples por média de blocos (anti-aliasing básico). */
  function decimate(samples, factor) {
    if (factor <= 1) return samples;
    var outLength = Math.floor(samples.length / factor);
    var out = new Float32Array(outLength);
    for (var i = 0; i < outLength; i++) {
      var sum = 0;
      for (var k = 0; k < factor; k++) sum += samples[i * factor + k];
      out[i] = sum / factor;
    }
    return out;
  }

  /*
   * Suavização temporal de 3 quadros (moda na janela) e fusão de quadros
   * consecutivos do mesmo acorde em segmentos. Segmentos < 0.6s saem.
   */
  function smoothAndMerge(frames, hopSec, durationSec) {
    if (!frames.length) return [];
    var smoothed = frames.map(function (frame, index) {
      var windowFrames = frames.slice(Math.max(0, index - 1), index + 2);
      var counts = {};
      windowFrames.forEach(function (item) {
        counts[item.chord] = (counts[item.chord] || 0) + 1;
      });
      var chord = frame.chord;
      var bestCount = counts[chord] || 0;
      Object.keys(counts).forEach(function (candidate) {
        if (counts[candidate] > bestCount) {
          chord = candidate;
          bestCount = counts[candidate];
        }
      });
      var matching = windowFrames.filter(function (item) { return item.chord === chord; });
      var confidence = matching.reduce(function (sum, item) {
        return sum + item.confidence;
      }, 0) / Math.max(1, matching.length);
      return { chord: chord, confidence: confidence };
    });

    var segments = [];
    smoothed.forEach(function (frame, index) {
      var start = index * hopSec;
      var end = Math.min(durationSec, start + hopSec);
      var last = segments[segments.length - 1];
      if (last && last.chord === frame.chord) {
        last.end = end;
        last._confidenceSum += frame.confidence;
        last._frames += 1;
      } else {
        segments.push({
          start: start,
          end: end,
          chord: frame.chord,
          confidence: frame.confidence,
          _confidenceSum: frame.confidence,
          _frames: 1
        });
      }
    });

    return segments
      .filter(function (segment) {
        return segment.chord !== "N" && segment.end - segment.start >= 0.6;
      })
      .map(function (segment) {
        return {
          start: round3(segment.start),
          end: round3(segment.end),
          chord: segment.chord,
          confidence: round3(segment._confidenceSum / segment._frames)
        };
      });
  }

  function round3(value) {
    return Math.round(value * 1000) / 1000;
  }

  /*
   * Analisa um AudioBuffer decodificado e devolve o contrato JSON v1.
   * Mono decimado para ~11025 Hz, fftSize 4096, hop de 0.5s,
   * gate de RMS < 0.012 tratado como silêncio.
   */
  function analyzeAudioBuffer(audioBuffer, title, includeSevenths) {
    var durationSec = audioBuffer && isFinite(audioBuffer.duration)
      ? audioBuffer.duration
      : 0;
    var result = {
      version: 1,
      source: "file",
      title: typeof title === "string" && title ? title : "Arquivo de áudio",
      durationSec: round3(durationSec),
      transpose: 0,
      segments: []
    };
    if (!audioBuffer || !audioBuffer.sampleRate || !audioBuffer.length) return result;

    var mono = mixToMono(audioBuffer);
    var factor = Math.max(1, Math.round(audioBuffer.sampleRate / 11025));
    var samples = decimate(mono, factor);
    var sampleRate = audioBuffer.sampleRate / factor;
    var fftSize = 4096;
    var hopSec = 0.5;
    var hopSamples = Math.max(1, Math.round(hopSec * sampleRate));
    var frames = [];

    for (var start = 0; start < samples.length; start += hopSamples) {
      var frame = new Float32Array(fftSize);
      var available = Math.min(fftSize, samples.length - start);
      var sumSquares = 0;
      for (var i = 0; i < available; i++) {
        frame[i] = samples[start + i];
        sumSquares += frame[i] * frame[i];
      }
      var rms = Math.sqrt(sumSquares / Math.max(1, available));
      if (rms < 0.012) {
        frames.push({ chord: "N", confidence: 0 });
        continue;
      }
      var magnitudes = fftMagnitudes(frame);
      var detected = matchChord(
        spectrumToChroma(magnitudes, sampleRate, fftSize),
        includeSevenths === true
      );
      frames.push({ chord: detected.chord, confidence: detected.confidence });
    }

    result.segments = smoothAndMerge(frames, hopSec, durationSec);
    return result;
  }

  var ROOT_ALIASES = {
    "Db": "C#", "D#": "Eb", "Gb": "F#", "G#": "Ab", "A#": "Bb",
    "E#": "F", "Fb": "E", "B#": "C", "Cb": "B"
  };

  function parseChord(chord) {
    if (typeof chord !== "string") return null;
    var match = chord.trim().match(/^([A-G][#b]?)(.*)$/);
    if (!match) return null;
    var suffix = match[2] || "";
    if (suffix !== "" && suffix !== "m" && suffix !== "7" && suffix !== "m7") {
      return null;
    }
    var canonical = ROOT_ALIASES[match[1]] || match[1];
    var root = NOTE_NAMES.indexOf(canonical);
    if (root < 0) return null;
    return {
      root: root,
      suffix: suffix,
      minor: suffix === "m" || suffix === "m7"
    };
  }

  function transposeChord(chord, semitones) {
    if (chord === "N") return "N";
    if (typeof chord !== "string") return chord;
    var match = chord.trim().match(/^([A-G][#b]?)(.*)$/);
    if (!match) return chord;
    var suffix = match[2] || "";
    if (suffix !== "" && suffix !== "m" && suffix !== "7" && suffix !== "m7") {
      return chord;
    }
    var canonical = ROOT_ALIASES[match[1]] || match[1];
    var parsedRoot = NOTE_NAMES.indexOf(canonical);
    if (parsedRoot < 0) return chord;
    var shift = Math.round(Number(semitones) || 0);
    var root = (((parsedRoot + shift) % 12) + 12) % 12;
    return NOTE_NAMES[root] + suffix;
  }

  function formatTime(sec) {
    var total = Math.max(0, Math.floor(Number(sec) || 0));
    var minutes = Math.floor(total / 60);
    var seconds = total % 60;
    return minutes + ":" + (seconds < 10 ? "0" : "") + seconds;
  }

  function exportChordText(result) {
    if (!result || !Array.isArray(result.segments)) return "";
    var transpose = Math.round(Number(result.transpose) || 0);
    var lines = [];
    if (result.title) lines.push(String(result.title));
    result.segments.forEach(function (segment) {
      var chord = transposeChord(segment.chord, transpose);
      var confidence = isFinite(segment.confidence)
        ? " (" + Math.round(segment.confidence * 100) + "%)"
        : "";
      lines.push(
        "[" + formatTime(segment.start) + "–" + formatTime(segment.end) + "] " +
        chord + confidence
      );
    });
    return lines.join("\n");
  }

  function sanitizeSegment(segment, durationSec) {
    if (!segment || typeof segment !== "object") return null;
    var start = Number(segment.start);
    var end = Number(segment.end);
    var confidence = Number(segment.confidence);
    if (!isFinite(start) || !isFinite(end) || end <= start) return null;
    if (segment.chord !== "N" && !parseChord(segment.chord)) return null;
    start = Math.max(0, start);
    if (durationSec > 0) end = Math.min(durationSec, end);
    if (end <= start) return null;
    return {
      start: round3(start),
      end: round3(end),
      chord: segment.chord,
      confidence: isFinite(confidence)
        ? round3(Math.max(0, Math.min(1, confidence)))
        : 0
    };
  }

  /*
   * Parser seguro do contrato JSON v1. Nunca lança exceção:
   * entrada inválida retorna null.
   */
  function parseSessionJson(text) {
    try {
      var data = typeof text === "string" ? JSON.parse(text) : text;
      if (!data || typeof data !== "object" || data.version !== 1) return null;
      if (!Array.isArray(data.segments)) return null;
      var durationSec = Number(data.durationSec);
      durationSec = isFinite(durationSec) && durationSec >= 0 ? durationSec : 0;
      var segments = data.segments
        .map(function (segment) { return sanitizeSegment(segment, durationSec); })
        .filter(Boolean)
        .sort(function (a, b) { return a.start - b.start; });
      if (!durationSec && segments.length) {
        durationSec = segments[segments.length - 1].end;
      }
      return {
        version: 1,
        source: data.source === "mic" ? "mic" : "file",
        title: typeof data.title === "string" && data.title
          ? data.title.slice(0, 200)
          : "Sessão importada",
        durationSec: round3(durationSec),
        transpose: Math.round(Number(data.transpose) || 0),
        segments: segments
      };
    } catch (error) {
      return null;
    }
  }

  var api = {
    NOTE_NAMES: NOTE_NAMES.slice(),
    TEMPLATES: TEMPLATES,
    MATCH_THRESHOLD: MATCH_THRESHOLD,
    SEVENTH_PENALTY: SEVENTH_PENALTY,
    MIN_ROOT_ENERGY: MIN_ROOT_ENERGY,
    MIN_SEVENTH_ENERGY: MIN_SEVENTH_ENERGY,
    spectrumToChroma: spectrumToChroma,
    matchChord: matchChord,
    detectLiveChord: detectLiveChord,
    fftMagnitudes: fftMagnitudes,
    analyzeAudioBuffer: analyzeAudioBuffer,
    smoothAndMerge: smoothAndMerge,
    transposeChord: transposeChord,
    formatTime: formatTime,
    exportChordText: exportChordText,
    parseSessionJson: parseSessionJson
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.Chords = api;
})(typeof window !== "undefined" ? window : globalThis);
