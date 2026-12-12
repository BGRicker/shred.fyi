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

// Opaque handle for Essentia's WASM vector allocations; must be .delete()'d after use
interface EssentiaVector {
  delete(): void;
}

declare module 'essentia.js/dist/essentia.js-core.es.js' {
  export class Essentia {
    constructor(wasmModule: unknown);
    // Vector conversion helpers (required — algorithms do not accept plain JS arrays)
    arrayToVector(arr: number[]): EssentiaVector;
    vectorToArray(vec: EssentiaVector): number[];
    // Processing methods — take/return native WASM vectors, not plain arrays
    // Window type is the 4th arg; zeroPhase (2nd) and size (3rd) can be omitted
    Windowing(signal: EssentiaVector, zeroPhase?: boolean, size?: number, type?: string): { frame: EssentiaVector };
    Spectrum(frame: EssentiaVector): { spectrum: EssentiaVector };
    SpectralPeaks(spectrum: EssentiaVector): { frequencies: EssentiaVector; magnitudes: EssentiaVector };
    HPCP(frequencies: EssentiaVector, magnitudes: EssentiaVector, size?: number): { hpcp: EssentiaVector };
  }
}
