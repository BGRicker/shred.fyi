declare module 'essentia.js' {
  export interface EssentiaJS {
    HPCP(audioBuffer: Float32Array): Float32Array;
    ChordsDetection(hpcp: Float32Array): { chords: string[]; strength: number[] };
    onRuntimeInitialized: Promise<void>;
    EssentiaWASM?: unknown;
  }

  export class Essentia implements EssentiaJS {
    constructor();
    HPCP(audioBuffer: Float32Array): Float32Array;
    ChordsDetection(hpcp: Float32Array): { chords: string[]; strength: number[] };
    onRuntimeInitialized: Promise<void>;
  }

  export const EssentiaWASM: unknown;
  export const EssentiaModel: unknown;
  export const EssentiaExtractor: unknown;
  export const EssentiaPlot: unknown;
}

// Declarations for specific dist paths used in dynamic imports
declare module 'essentia.js/dist/essentia-wasm.es.js' {
  export default function EssentiaWASM(): Promise<unknown>;
}

declare module 'essentia.js/dist/essentia.js-core.es.js' {
  export class Essentia {
    constructor(wasmModule: unknown);
    Windowing(signal: Float32Array, type?: string): { frame: Float32Array };
    Spectrum(frame: Float32Array): { spectrum: Float32Array };
    SpectralPeaks(spectrum: Float32Array): { frequencies: Float32Array; magnitudes: Float32Array };
    HPCP(frequencies: Float32Array, magnitudes: Float32Array, size?: number): { hpcp: Float32Array };
  }
}
