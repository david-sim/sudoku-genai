import '@testing-library/jest-dom/vitest'

// React 18.3+ requires this flag for act() to be allowed in tests.
const globalScope = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT?: boolean
}
globalScope.IS_REACT_ACT_ENVIRONMENT = true
