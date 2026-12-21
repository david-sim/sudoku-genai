import { describe, it, expect } from 'vitest';
import {
  GRID_CONFIGS,
  getGridConfig,
  isSupportedSize,
  isAntiKnightSupportedSize,
  resolveVariantOptions,
} from '../sudoku/config';
import { UnsupportedSizeError, UnsupportedVariantError } from '../sudoku/errors';

describe('grid config', () => {
  it('exposes geometry for every supported size', () => {
    expect(GRID_CONFIGS[4]).toMatchObject({
      size: 4,
      boxHeight: 2,
      boxWidth: 2,
      boxesPerRow: 2,
      symbols: 4,
    });
    expect(GRID_CONFIGS[6]).toMatchObject({
      size: 6,
      boxHeight: 2,
      boxWidth: 3,
      boxesPerRow: 2,
      symbols: 6,
    });
    expect(GRID_CONFIGS[9]).toMatchObject({
      size: 9,
      boxHeight: 3,
      boxWidth: 3,
      boxesPerRow: 3,
      symbols: 9,
    });
    expect(GRID_CONFIGS[12]).toMatchObject({
      size: 12,
      boxHeight: 3,
      boxWidth: 4,
      boxesPerRow: 3,
      symbols: 12,
    });
  });

  it('12x12 uses 3x4 boxes (4 box rows x 3 box columns)', () => {
    const config = getGridConfig(12);
    expect(config.boxHeight).toBe(3);
    expect(config.boxWidth).toBe(4);
    expect(config.boxesPerRow).toBe(3);
    expect(config.boxHeight * 4).toBe(12);
    expect(config.boxWidth * 3).toBe(12);
  });

  it('preserves the baseline removal targets', () => {
    expect(GRID_CONFIGS[4].removal).toEqual({ easy: 6, hard: 9, default: 4 });
    expect(GRID_CONFIGS[6].removal).toEqual({ easy: 14, hard: 21, default: 12 });
    expect(GRID_CONFIGS[9].removal).toEqual({ easy: 35, hard: 50, default: 35 });
  });

  it('defines the 12x12 targets with the approved tolerance band', () => {
    expect(GRID_CONFIGS[12].removal).toEqual({ easy: 58, hard: 79, default: 58 });
    expect(GRID_CONFIGS[12].tolerance.easy).toEqual({ min: 56, max: 60 });
    expect(GRID_CONFIGS[12].tolerance.hard).toEqual({ min: 77, max: 81 });
  });

  it('marks Anti-Knight support per size', () => {
    expect(isAntiKnightSupportedSize(9)).toBe(true);
    expect(isAntiKnightSupportedSize(12)).toBe(true);
    expect(isAntiKnightSupportedSize(4)).toBe(false);
    expect(isAntiKnightSupportedSize(6)).toBe(false);
  });

  it('rejects unsupported sizes and variant combinations', () => {
    expect(() => getGridConfig(5 as never)).toThrow(UnsupportedSizeError);
    expect(() => resolveVariantOptions(4, { variant: 'anti_knight' })).toThrow(
      UnsupportedVariantError
    );
    expect(() => resolveVariantOptions(9, { variant: 'diagonal' as never })).toThrow(
      UnsupportedVariantError
    );
    expect(() => resolveVariantOptions(9, { variantVersion: 2 })).toThrow();
  });

  it('resolves the classic default', () => {
    const resolved = resolveVariantOptions(9);
    expect(resolved).toEqual({
      variant: 'classic',
      variantVersion: 1,
      useKnight: false,
    });
  });

  it('isSupportedSize is a type guard', () => {
    expect(isSupportedSize(12)).toBe(true);
    expect(isSupportedSize(16)).toBe(false);
    expect(isSupportedSize('9' as never)).toBe(false);
  });
});
