/**
 * CSP-safe AudioWorkletProcessor for Hermes real-time full-duplex voice calls.
 * Served as a static `'self'` asset (`/audio/voice-live-worklet.js`, no object URLs)
 * to comply with Tauri `script-src 'self' hermesui: http://hermesui.localhost`.
 *
 * Captures mono Float32 mic audio, resamples continuously via linear interpolation
 * to targetSampleRate (default 16000 Hz), encodes signed 16-bit little-endian PCM
 * chunks (~20-40 ms), computes RMS [0..1], and transfers ArrayBuffers to main thread.
 */
class VoiceLiveCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    const targetRate = Number(opts.targetSampleRate);
    this._targetSampleRate = Number.isFinite(targetRate) && targetRate > 0 ? targetRate : 16000;
    const requestedChunk = Number(opts.chunkSamples);
    this._chunkSamples =
      Number.isFinite(requestedChunk) && requestedChunk >= 320 && requestedChunk <= 640
        ? Math.trunc(requestedChunk)
        : 480; // 30 ms at 16 kHz = 960 bytes

    this._ratio = sampleRate / this._targetSampleRate;
    this._phase = 0;
    this._prevSample = 0;
    this._hasPrev = false;
    this._outBuffer = new Float32Array(this._chunkSamples);
    this._outPos = 0;
    this._stopped = false;

    this.port.onmessage = (event) => {
      if (event && event.data && event.data.type === "stop") {
        this._stopped = true;
      }
    };
  }

  _flushChunk() {
    const count = this._chunkSamples;
    const pcmBuffer = new ArrayBuffer(count * 2);
    const view = new DataView(pcmBuffer);
    let sumSq = 0;
    for (let i = 0; i < count; i += 1) {
      const clamped = Math.max(-1, Math.min(1, this._outBuffer[i]));
      sumSq += clamped * clamped;
      const sample = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
      view.setInt16(i * 2, Math.max(-32768, Math.min(32767, sample)), true);
    }
    const rms = Math.min(1, Math.sqrt(sumSq / count));
    this._outPos = 0;
    this.port.postMessage({ type: "pcm", buffer: pcmBuffer, rms }, [pcmBuffer]);
  }

  process(inputs) {
    if (this._stopped) return false;
    const channel = inputs && inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) return true;

    const len = channel.length;
    if (!this._hasPrev) {
      this._prevSample = channel[0];
      this._hasPrev = true;
    }

    const lastIndex = len - 1;
    while (this._phase <= lastIndex) {
      const idx0 = Math.floor(this._phase);
      const frac = this._phase - idx0;
      const s0 = idx0 < 0 ? this._prevSample : channel[idx0];
      const s1 = frac === 0 ? s0 : idx0 + 1 < 0 ? this._prevSample : channel[idx0 + 1];
      this._outBuffer[this._outPos] = s0 + (s1 - s0) * frac;
      this._outPos += 1;
      if (this._outPos >= this._chunkSamples) {
        this._flushChunk();
      }
      this._phase += this._ratio;
    }

    this._prevSample = channel[lastIndex];
    this._phase -= len;
    return !this._stopped;
  }
}

registerProcessor("voice-live-capture", VoiceLiveCaptureProcessor);
