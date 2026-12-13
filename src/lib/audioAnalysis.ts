/**
 * Real-Time Audio Analysis Library for Guitar Practice Assistant
 * 
 * Uses Essentia.js (WASM) for robust HPCP extraction and chord detection.
 */

import { Chord, Note } from 'tonal';
import Essentia from 'essentia.js/dist/essentia.js-core.es.js';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const CHORD_ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const CHORD_QUALITIES = ['', 'm', '7', 'maj7', 'm7'];

// Detection parameters
const MIN_FRAMES = 10;           // Faster response (Essentia is more stable)
const STARTUP_DELAY_FRAMES = 10;
const CONFIDENCE_THRESHOLD = 0.6; // Higher confidence required
const HYSTERESIS = 0.05;         // 5%: enough to debounce noise, allows C→C7 transitions

export interface ChordDetectionEvent {
  chord: string;
  confidence: number;
  timestamp: number;
}

export interface AudioAnalysisResult {
  chords: string[];
  confidence: number;
  timestamp: number;
}

interface ChordTemplate {
  name: string;
  hpcp: number[];
  noteCount: number;
}

// Declare the global EssentiaWASM which is loaded via script tag
declare global {
  interface Window {
    EssentiaWASM: any;
  }
}

export class AudioAnalyzer {
  private isInitialized = false;
  private audioContext: AudioContext | null = null;
  private analyserNode: AnalyserNode | null = null;
  private mediaStream: MediaStream | null = null;
  private isRecording = false;
  private onChordDetected?: (event: ChordDetectionEvent) => void;
  private animationFrame?: number;

  private lastEmittedChord: string | null = null;
  private candidateChord: string | null = null;
  private consecutiveDetections = 0;
  private frameCount = 0;

  private chordTemplates: ChordTemplate[] = [];

  // Essentia components
  private essentia: any = null;

  constructor() {
    this.initializeTemplates();
    this.initEssentia(); // Start async init
  }

  private initializeTemplates() {
    CHORD_ROOTS.forEach(root => {
      CHORD_QUALITIES.forEach(quality => {
        const chordName = `${root}${quality}`;
        const chord = Chord.get(chordName);
        if (chord.empty || chord.notes.length < 3) return;

        const hpcp = new Array(12).fill(0);
        chord.notes.forEach(note => {
          const pc = Note.chroma(note); // works for all enharmonic spellings (Eb, Bb, Ab, etc.)
          if (pc != null) hpcp[pc] = 1.0;
        });

        const norm = Math.sqrt(hpcp.reduce((s, v) => s + v * v, 0));
        if (norm > 0) for (let i = 0; i < 12; i++) hpcp[i] /= norm;

        this.chordTemplates.push({ name: chord.symbol, hpcp, noteCount: chord.notes.length });
      });
    });
    console.log(`[Init] ${this.chordTemplates.length} templates`);
  }

  // Hook to initialize Essentia WASM
  async initEssentia(): Promise<void> {
    if (this.isInitialized) return;

    return new Promise((resolve, reject) => {
      const check = () => {
        if (typeof window !== 'undefined' && window.EssentiaWASM) {
          window.EssentiaWASM()
            .then((wasmModule: any) => {
              try {
                this.essentia = new (Essentia as any)(wasmModule);
                this.isInitialized = true;
                console.log('[Essentia] Initialized');
                resolve();
              } catch (e) {
                reject(e);
              }
            })
            .catch(reject);
        } else {
          setTimeout(check, 100);
        }
      };
      check();
    });
  }

  async requestMicrophoneAccess(): Promise<MediaStream> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        sampleRate: 44100,
        channelCount: 1,
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false
      }
    });
    this.mediaStream = stream;
    return stream;
  }

  async startRecording(onChordDetected: (event: ChordDetectionEvent) => void): Promise<void> {
    if (!this.isInitialized) {
      await this.initEssentia();
    }

    if (this.isRecording) return;

    const stream = await this.requestMicrophoneAccess();
    this.audioContext = new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
    const source = this.audioContext.createMediaStreamSource(stream);

    this.analyserNode = this.audioContext.createAnalyser();
    this.analyserNode.fftSize = 4096; // 4096 is standard for HPCP
    this.analyserNode.smoothingTimeConstant = 0.0; // We want raw data for Essentia

    source.connect(this.analyserNode);

    this.onChordDetected = onChordDetected;
    this.isRecording = true;
    this.lastEmittedChord = null;
    this.candidateChord = null;
    this.consecutiveDetections = 0;
    this.frameCount = 0;

    console.log('[Recording] Started with Essentia');
    this.runLoop();
  }

  private runLoop() {
    if (!this.analyserNode || !this.essentia) return;

    const bufferSize = 4096;
    const timeData = new Float32Array(bufferSize);

    const analyze = () => {
      if (!this.isRecording || !this.analyserNode || !this.essentia) return;

      this.analyserNode.getFloatTimeDomainData(timeData);
      this.frameCount++;

      if (this.frameCount < STARTUP_DELAY_FRAMES) {
        requestAnimationFrame(analyze);
        return;
      }

      // Silence gate (RMS < -40 dBfs)
      let rms = 0;
      for (let i = 0; i < bufferSize; i++) rms += timeData[i] * timeData[i];
      rms = Math.sqrt(rms / bufferSize);
      if (rms < 0.01) {
        this.consecutiveDetections = 0;
        requestAnimationFrame(analyze);
        return;
      }

      // Essentia algorithms require WASM native vectors; free each in a finally block
      let inputVec, windowedOut, spectrumOut, peaksOut, hpcpOut;
      try {
        inputVec = this.essentia.arrayToVector(Array.from(timeData));
        // Window type is 4th arg; zeroPhase=false, size=bufferSize
        windowedOut = this.essentia.Windowing(inputVec, false, bufferSize, 'hann');
        spectrumOut = this.essentia.Spectrum(windowedOut.frame);
        peaksOut = this.essentia.SpectralPeaks(spectrumOut.spectrum);
        hpcpOut = this.essentia.HPCP(peaksOut.frequencies, peaksOut.magnitudes);
        // Essentia HPCP is A-first (index 0 = A); Note.chroma templates are C-first.
        // Rotate by +3 so C-first[j] = A-first[(j+3) % 12]
        const hpcpRaw = this.essentia.vectorToArray(hpcpOut.hpcp) as number[];
        const chroma = Array.from({ length: 12 }, (_, j) => hpcpRaw[(j + 3) % 12]);

        const result = this.detectFromChroma(chroma);
        if (result && this.onChordDetected) {
          this.onChordDetected(result);
        }
      } catch (err) {
        console.error("Essentia processing error:", err);
      } finally {
        try { inputVec?.delete(); } catch { /* ignore */ }
        try { windowedOut?.frame.delete(); } catch { /* ignore */ }
        try { spectrumOut?.spectrum.delete(); } catch { /* ignore */ }
        try { peaksOut?.frequencies.delete(); } catch { /* ignore */ }
        try { peaksOut?.magnitudes.delete(); } catch { /* ignore */ }
        try { hpcpOut?.hpcp.delete(); } catch { /* ignore */ }
      }

      if (this.isRecording) {
        this.animationFrame = requestAnimationFrame(analyze);
      }
    };
    analyze();
  }

  private detectFromChroma(hpcp: number[]): ChordDetectionEvent | null {
    // L2-normalize input so cosine similarity = dot product with L2-normalized templates
    const inputNorm = Math.sqrt(hpcp.reduce((s, v) => s + v * v, 0));
    if (inputNorm < 0.0001) return null;
    const normalizedHPCP = hpcp.map(v => v / inputNorm);

    let best: string | null = null;
    let bestScore = 0;

    for (const t of this.chordTemplates) {
      let score = 0;
      for (let i = 0; i < 12; i++) score += normalizedHPCP[i] * t.hpcp[i];
      // Both vectors are L2-normalized — score is cosine similarity; no /sqrt(noteCount)
      if (score > bestScore) {
        bestScore = score;
        best = t.name;
      }
    }

    if (this.frameCount % 60 === 0) {
      console.log(`[Essentia] Best: ${best} (${bestScore.toFixed(2)})`);
    }

    if (bestScore < CONFIDENCE_THRESHOLD || !best) {
      this.consecutiveDetections = 0;
      return null;
    }

    // Hysteresis: both scores are cosine similarities on the same scale
    if (this.lastEmittedChord && best !== this.lastEmittedChord) {
      const currentTemplate = this.chordTemplates.find(t => t.name === this.lastEmittedChord);
      if (currentTemplate) {
        let currentScore = 0;
        for (let i = 0; i < 12; i++) currentScore += normalizedHPCP[i] * currentTemplate.hpcp[i];
        if (bestScore < currentScore * (1 + HYSTERESIS)) {
          this.consecutiveDetections = 0;
          return null;
        }
      }
    }

    // Debounce
    if (best === this.candidateChord) {
      this.consecutiveDetections++;
    } else {
      this.candidateChord = best;
      this.consecutiveDetections = 1;
    }

    if (this.consecutiveDetections >= MIN_FRAMES) {
      const isNewChord = this.candidateChord !== this.lastEmittedChord;
      // Also emit on first reaching MIN_FRAMES so a chord returning after silence
      // re-emits within MIN_FRAMES frames instead of waiting 60 frames for the heartbeat
      const isFirstConfidence = this.consecutiveDetections === MIN_FRAMES;
      const isSustainedHeartbeat = this.consecutiveDetections % 60 === 0;
      if (isNewChord || isFirstConfidence || isSustainedHeartbeat) {
        const reason = isNewChord ? 'new' : isFirstConfidence ? 'resume' : 'sustained';
        console.log(`[EMIT] ${this.candidateChord} (${reason})`);
        this.lastEmittedChord = this.candidateChord;
        return { chord: this.candidateChord!, confidence: bestScore, timestamp: Date.now() };
      }
    }

    return null;
  }

  stopRecording(): void {
    this.isRecording = false;
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(t => t.stop());
      this.mediaStream = null;
    }
    if (this.audioContext) {
      this.audioContext.close();
      this.audioContext = null;
    }
    this.analyserNode = null;
    this.lastEmittedChord = null;
    this.candidateChord = null;
    this.consecutiveDetections = 0;

    console.log('[Recording] Stopped');
  }

  isRecordingActive(): boolean { return this.isRecording; }
  isReady(): boolean { return this.isInitialized; }

  getChordTrackingState() {
    return {
      lastEmittedChord: this.lastEmittedChord,
      candidateChord: this.candidateChord,
      consecutiveDetections: this.consecutiveDetections,
    };
  }
}
