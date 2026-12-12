/**
 * Real-Time Audio Analysis Library for Guitar Practice Assistant
 * 
 * Uses Essentia.js (WASM) for robust HPCP extraction and chord detection.
 */

import { Chord } from 'tonal';
import Essentia from 'essentia.js/dist/essentia.js-core.es.js';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const CHORD_ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const CHORD_QUALITIES = ['', 'm', '7', 'maj7', 'm7'];

// Detection parameters
const MIN_FRAMES = 10;           // Faster response (Essentia is more stable)
const STARTUP_DELAY_FRAMES = 10;
const CONFIDENCE_THRESHOLD = 0.6; // Higher confidence required
const HYSTERESIS = 0.2;          // Stronger hysteresis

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
          const idx = NOTE_NAMES.indexOf(note);
          if (idx >= 0) hpcp[idx] = 1.0;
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
          try {
            window.EssentiaWASM().then((wasmModule: any) => {
              // Instantiate the Essentia JS wrapper with the backend
              this.essentia = new (Essentia as any)(wasmModule);
              this.isInitialized = true;
              console.log('[Essentia] Initialized via global WASM + JS Core');
              resolve();
            });
          } catch (e) {
            console.error('Error initializing Essentia:', e);
            reject(e);
          }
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
    const timeData = new Float32Array(bufferSize); // Get float time data directly

    // Create algos
    let algoWindow: any, algoSpectrum: any, algoHPCP: any;

    try {
      // @ts-ignore
      algoWindow = new this.essentia.Windowing("hann", bufferSize);
      // @ts-ignore
      algoSpectrum = new this.essentia.Spectrum();
      // @ts-ignore
      algoHPCP = new this.essentia.HPCP();
    } catch (e) {
      console.warn("Constructor args failed, trying defaults", e);
      try {
        // @ts-ignore
        algoWindow = new this.essentia.Windowing();
        // @ts-ignore
        algoSpectrum = new this.essentia.Spectrum();
        // @ts-ignore
        algoHPCP = new this.essentia.HPCP();
      } catch (e2) {
        console.error("Failed to create algorithms", e2);
        return;
      }
    }

    const _window = algoWindow;
    const _spectrum = algoSpectrum;
    const _hpcp = algoHPCP;

    // Vector wrappers for memory views (Essentia specific)
    // @ts-ignore
    const vecIn = new this.essentia.std_vector_float();
    // @ts-ignore
    const vecWindowed = new this.essentia.std_vector_float();
    // @ts-ignore
    const vecSpectrum = new this.essentia.std_vector_float();
    // @ts-ignore
    const vecHPCP = new this.essentia.std_vector_float();

    const analyze = () => {
      if (!this.isRecording || !this.analyserNode || !this.essentia) {
        // Cleanup
        try {
          _window.delete(); _spectrum.delete(); _hpcp.delete();
          vecIn.delete(); vecWindowed.delete(); vecSpectrum.delete(); vecHPCP.delete();
        } catch (e) { /* ignore cleanup errors */ }
        return;
      }

      this.analyserNode.getFloatTimeDomainData(timeData);

      this.frameCount++;

      // Startup gate
      if (this.frameCount < STARTUP_DELAY_FRAMES) {
        if (this.isRecording) requestAnimationFrame(analyze);
        return;
      }

      // Check silence (RMS)
      let rms = 0;
      for (let i = 0; i < timeData.length; i++) rms += timeData[i] * timeData[i];
      rms = Math.sqrt(rms / timeData.length);

      if (rms < 0.01) { // -40dBfs
        this.consecutiveDetections = 0;
        if (this.isRecording) requestAnimationFrame(analyze);
        return;
      }

      try {
        // 1. Array -> Vector
        vecIn.resize(bufferSize, 0);
        for (let i = 0; i < bufferSize; i++) {
          vecIn.set(i, timeData[i]);
        }

        // 2. Windowing
        _window.compute(vecIn, vecWindowed);

        // 3. Spectrum
        _spectrum.compute(vecWindowed, vecSpectrum);

        // 4. HPCP
        _hpcp.compute(vecSpectrum, vecHPCP);

        // 5. Read back HPCP
        const chroma = new Array(12);
        for (let i = 0; i < 12; i++) chroma[i] = vecHPCP.get(i);

        // 6. Detect Chord
        const result = this.detectFromChroma(chroma);

        if (result && this.onChordDetected) {
          this.onChordDetected(result);
        }
      } catch (err) {
        console.error("Essentia processing error:", err);
      }

      if (this.isRecording) {
        this.animationFrame = requestAnimationFrame(analyze);
      }
    };
    analyze();
  }

  private detectFromChroma(hpcp: number[]): ChordDetectionEvent | null {
    // Normalize HPCP
    const maxVal = Math.max(...hpcp, 0.00001);
    const normalizedHPCP = hpcp.map(v => v / maxVal);

    // Match templates
    let best: string | null = null;
    let bestScore = 0;

    for (const t of this.chordTemplates) {
      let score = 0;
      for (let i = 0; i < 12; i++) score += normalizedHPCP[i] * t.hpcp[i];
      // Normalize by chord size
      const normalizedScore = score / Math.sqrt(t.noteCount);
      if (normalizedScore > bestScore) {
        bestScore = normalizedScore;
        best = t.name;
      }
    }

    // Debug
    if (this.frameCount % 60 === 0) {
      console.log(`[Essentia] Best: ${best} (${bestScore.toFixed(2)})`);
    }

    if (bestScore < CONFIDENCE_THRESHOLD || !best) {
      this.consecutiveDetections = 0;
      return null;
    }

    // Hysteresis
    if (this.lastEmittedChord && best !== this.lastEmittedChord) {
      const currentTemplate = this.chordTemplates.find(t => t.name === this.lastEmittedChord);
      if (currentTemplate) {
        let currentScore = 0;
        for (let i = 0; i < 12; i++) currentScore += normalizedHPCP[i] * currentTemplate.hpcp[i];

        if (bestScore < currentScore * (1 + HYSTERESIS)) {
          // Not strong enough to switch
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

    if (this.consecutiveDetections >= MIN_FRAMES && this.candidateChord !== this.lastEmittedChord) {
      console.log(`[EMIT] ${this.candidateChord}`);
      this.lastEmittedChord = this.candidateChord;
      return { chord: this.candidateChord!, confidence: bestScore, timestamp: Date.now() };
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
