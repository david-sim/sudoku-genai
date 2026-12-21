import { GridSize, Variant } from '../types';
import {
  InvalidVariantVersionError,
  UnsupportedSizeError,
  UnsupportedVariantError,
} from './errors';

export interface ClueTolerance {
  min: number;
  max: number;
}

export interface GridConfig {
  size: GridSize;
  boxHeight: number;
  boxWidth: number;
  boxesPerRow: number;
  symbols: number;
  removal: { easy: number; hard: number; default: number };
  tolerance: { easy: ClueTolerance; hard: ClueTolerance };
  generationBudgetMs: number;
  allowAntiKnight: boolean;
}

// Central grid configuration (REQ-062). One entry per supported size; no
// box geometry is hard-coded in the solver or generator.
export const GRID_CONFIGS: Record<GridSize, GridConfig> = {
  4: {
    size: 4,
    boxHeight: 2,
    boxWidth: 2,
    boxesPerRow: 2,
    symbols: 4,
    removal: { easy: 6, hard: 9, default: 4 },
    tolerance: {
      easy: { min: 6, max: 6 },
      hard: { min: 9, max: 9 },
    },
    generationBudgetMs: 5000,
    allowAntiKnight: false,
  },
  6: {
    size: 6,
    boxHeight: 2,
    boxWidth: 3,
    boxesPerRow: 2,
    symbols: 6,
    removal: { easy: 14, hard: 21, default: 12 },
    tolerance: {
      easy: { min: 14, max: 14 },
      hard: { min: 21, max: 21 },
    },
    generationBudgetMs: 5000,
    allowAntiKnight: false,
  },
  9: {
    size: 9,
    boxHeight: 3,
    boxWidth: 3,
    boxesPerRow: 3,
    symbols: 9,
    removal: { easy: 35, hard: 50, default: 35 },
    tolerance: {
      easy: { min: 35, max: 35 },
      hard: { min: 50, max: 50 },
    },
    generationBudgetMs: 5000,
    allowAntiKnight: true,
  },
  12: {
    size: 12,
    boxHeight: 3,
    boxWidth: 4,
    boxesPerRow: 3,
    symbols: 12,
    removal: { easy: 58, hard: 79, default: 58 },
    // 12x12 targets are 58 (easy) / 79 (hard) with tolerance +/- 2 (SPEC-001 Rev.
    // T-025 / section 16.10.8).
    tolerance: {
      easy: { min: 56, max: 60 },
      hard: { min: 77, max: 81 },
    },
    generationBudgetMs: 5000,
    allowAntiKnight: true,
  },
};

export function isSupportedSize(value: unknown): value is GridSize {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    (value === 4 || value === 6 || value === 9 || value === 12)
  );
}

export function getGridConfig(size: GridSize): GridConfig {
  if (!isSupportedSize(size)) {
    throw new UnsupportedSizeError(`Unsupported grid size: ${String(size)}`);
  }
  return GRID_CONFIGS[size];
}

export function isAntiKnightSupportedSize(size: GridSize): boolean {
  return size === 9 || size === 12;
}

export interface VariantOptions {
  variant?: Variant;
  variantVersion?: number;
}

export interface ResolvedVariantOptions {
  variant: Variant;
  variantVersion: number;
  useKnight: boolean;
}

export function resolveVariantOptions(
  size: GridSize,
  options?: VariantOptions
): ResolvedVariantOptions {
  const variant = options?.variant ?? 'classic';
  if (variant !== 'classic' && variant !== 'anti_knight') {
    throw new UnsupportedVariantError(`Unknown variant: ${String(variant)}`);
  }
  if (variant === 'anti_knight' && !isAntiKnightSupportedSize(size)) {
    throw new UnsupportedVariantError(
      `Anti-Knight is not supported for grid size ${String(size)}`
    );
  }
  const variantVersion = options?.variantVersion ?? 1;
  if (variantVersion !== 1) {
    throw new InvalidVariantVersionError(
      `Unsupported variant version: ${String(variantVersion)}`
    );
  }
  return { variant, variantVersion, useKnight: variant === 'anti_knight' };
}
