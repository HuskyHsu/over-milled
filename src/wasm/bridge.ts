import init, { MillEngine, InitOutput } from './pkg/over_milled_core.js';

export interface MillViews {
  colorGrid: Uint8Array<ArrayBuffer>;
  heightfield: Float32Array<ArrayBuffer>;
  bankVolume: Float32Array<ArrayBuffer>;
  bankColors: Uint8Array<ArrayBuffer>;
  rollColThick: Float32Array<ArrayBuffer>;
}

export class WasmMillBridge {
  public readonly engine: MillEngine;
  private wasm: InitOutput;
  private cachedBuffer: ArrayBufferLike | null = null;
  private views!: MillViews;

  private constructor(wasm: InitOutput, engine: MillEngine) {
    this.wasm = wasm;
    this.engine = engine;
    this.rebindViews();
  }

  public static async create(presetIdx = 0): Promise<WasmMillBridge> {
    const wasm = await init();
    const engine = new MillEngine(presetIdx);
    return new WasmMillBridge(wasm, engine);
  }

  /**
   * Returns zero-copy typed array views into Wasm linear memory.
   * Automatically rebinds if memory.grow() replaced the underlying ArrayBuffer.
   */
  public getViews(): MillViews {
    if (this.cachedBuffer !== this.wasm.memory.buffer) {
      this.rebindViews();
    }
    return this.views;
  }

  private rebindViews(): void {
    const buf = this.wasm.memory.buffer as ArrayBuffer;
    this.cachedBuffer = buf;
    this.views = {
      colorGrid: new Uint8Array(buf, this.engine.color_ptr(), this.engine.color_len()),
      heightfield: new Float32Array(buf, this.engine.height_ptr(), this.engine.height_len()),
      bankVolume: new Float32Array(buf, this.engine.bank_ptr(), this.engine.bank_len()),
      bankColors: new Uint8Array(buf, this.engine.bank_colors_ptr(), this.engine.bank_colors_len()),
      rollColThick: new Float32Array(buf, this.engine.roll_col_thick_ptr(), this.engine.roll_col_thick_len()),
    };
  }
}
