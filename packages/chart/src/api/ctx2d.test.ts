import { describe, expect, expectTypeOf, it } from 'vitest';
import { CTX2D_METHODS, CTX2D_PROPERTIES, type Ctx2D } from './ctx2d.ts';
import { RecordingContext } from './recording.ts';

describe('Ctx2D', () => {
  it("is a subset of the browser's 2D context, so a canvas's context is a Ctx2D as it is", () => {
    expectTypeOf<CanvasRenderingContext2D>().toExtend<Ctx2D>();
    expectTypeOf<RecordingContext>().toExtend<Ctx2D>();
  });

  it('lists every method and property once', () => {
    const names = [...CTX2D_METHODS, ...CTX2D_PROPERTIES];
    expect(new Set(names).size).toBe(names.length);
    expect(CTX2D_METHODS).toHaveLength(28);
    expect(CTX2D_PROPERTIES).toHaveLength(11);
  });

  it('is what RecordingContext implements, member for member', () => {
    const prototype = RecordingContext.prototype;
    for (const method of CTX2D_METHODS) {
      expect(typeof Reflect.get(prototype, method), method).toBe('function');
    }
    for (const property of CTX2D_PROPERTIES) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
      expect(typeof descriptor?.get, property).toBe('function');
      expect(typeof descriptor?.set, property).toBe('function');
    }
  });
});
