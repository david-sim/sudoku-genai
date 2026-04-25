# Development Guide

## Getting Started

### Prerequisites

- Node.js 18.x or higher
- npm 9.x or higher
- Git
- Code editor (VS Code recommended)

### Initial Setup

```bash
# Clone the repository
git clone https://github.com/yourusername/sudoku-genai.git
cd sudoku-genai

# Install dependencies
npm install

# Start development server
npm run dev
```

Visit `http://localhost:3000` to see the application.

## Project Structure

```
src/
├── components/              # React components
│   ├── GameSetup.tsx        # Initial setup screen
│   ├── GameSetup.css        # Setup screen styles
│   ├── SudokuGrid.tsx       # Grid container
│   ├── SudokuGrid.css       # Grid styles
│   ├── SudokuCell.tsx       # Individual cell
│   ├── SudokuCell.css       # Cell styles
│   ├── GameControls.tsx     # Control buttons
│   └── GameControls.css     # Control styles
├── sudokuGenerator.ts       # Puzzle generation logic
├── sudokuSolver.ts          # Solving and validation
├── types.ts                 # TypeScript definitions
├── App.tsx                  # Main app component
├── App.css                  # App styles
├── main.tsx                 # Entry point
└── index.css                # Global styles
```

## Available Scripts

```bash
# Development
npm run dev          # Start dev server with hot reload
npm run build        # Build for production
npm run preview      # Preview production build
npm run lint         # Run ESLint
```

## Algorithm Overview

### Sudoku Generation

The algorithm uses backtracking to generate valid Sudoku puzzles:

1. **Create Complete Grid**: Fill grid with valid numbers using backtracking
2. **Remove Numbers**: Strategically remove cells while maintaining unique solution
3. **Validate**: Ensure puzzle has exactly one solution

```typescript
// Simplified generation flow
function generate(size: GridSize, difficulty?: Difficulty) {
  const grid = createEmptyGrid(size);
  fillGrid(grid); // Backtracking
  const cellsToRemove = getCellsToRemove(size, difficulty);
  return removeNumbers(grid, cellsToRemove);
}
```

### Sudoku Validation

Validation checks three constraints:

1. **Row Constraint**: Each row contains unique numbers 1-N
2. **Column Constraint**: Each column contains unique numbers 1-N
3. **Box Constraint**: Each box contains unique numbers 1-N

```typescript
function isValid(row: number, col: number, num: number): boolean {
  return checkRow(row, num) && 
         checkColumn(col, num) && 
         checkBox(row, col, num);
}
```

## Component Architecture

### State Management

The app uses React hooks for state management:

```typescript
// Game state
const [gameState, setGameState] = useState<GameState | null>(null);

// Timer effect
useEffect(() => {
  const interval = setInterval(() => {
    // Update elapsed time
  }, 1000);
  return () => clearInterval(interval);
}, [gameState]);
```

### Component Hierarchy

```
App
├── GameSetup (when !gameState)
│   ├── Size selection
│   ├── Difficulty selection
│   └── Start button
└── Game View (when gameState)
    ├── Header (grid info, back button)
    ├── SudokuGrid
    │   └── SudokuCell (81 for 9×9)
    ├── GameControls
    │   ├── Timer
    │   ├── New Game button
    │   ├── Reset button
    │   └── Check button
    └── Footer (premium upsell)
```

## Styling Guidelines

### CSS Conventions

- Use BEM-like naming: `.component-element--modifier`
- Mobile-first responsive design
- CSS custom properties for theming
- Dark mode support with `@media (prefers-color-scheme: dark)`

### Responsive Breakpoints

```css
/* Mobile: < 768px (default) */
/* Tablet: 768px - 1024px */
@media (min-width: 768px) { }

/* Desktop: > 1024px */
@media (min-width: 1024px) { }
```

## Adding New Features

### Adding a New Grid Size

1. Update `GridSize` type in `types.ts`:
```typescript
export type GridSize = 4 | 6 | 9 | 12 | 16 | 20; // Add 20×20
```

2. Update box dimensions in `sudokuSolver.ts`:
```typescript
const boxSizes: Record<GridSize, number> = {
  // ... existing
  20: 4, // or 5, depending on desired box size
};
```

3. Add CSS grid template in `SudokuGrid.css`:
```css
.sudoku-grid.size-20 {
  grid-template-columns: repeat(20, 1fr);
}
```

### Adding a New Difficulty Level

1. Update `Difficulty` type:
```typescript
export type Difficulty = 'easy' | 'medium' | 'hard' | 'expert';
```

2. Update removal rates in `sudokuGenerator.ts`:
```typescript
const removalRates: Record<GridSize, { /* ... */ }> = {
  9: { easy: 35, medium: 45, hard: 50, expert: 60 },
  // ...
};
```

3. Update UI in `GameSetup.tsx` to show new option.

## Testing

### Manual Testing Checklist

- [ ] All grid sizes generate valid puzzles
- [ ] Timer starts and stops correctly
- [ ] Reset button clears only user entries
- [ ] Check solution detects incorrect entries
- [ ] Responsive on mobile, tablet, desktop
- [ ] Dark mode works properly
- [ ] No console errors

### Browser Compatibility

Test on:
- Chrome (latest)
- Firefox (latest)
- Safari (latest)
- Edge (latest)
- Mobile browsers (iOS Safari, Chrome Mobile)

## Performance Optimization

### Bundle Size

Current targets:
- Total bundle: < 200KB gzipped
- Vendor bundle: < 150KB gzipped
- App bundle: < 50KB gzipped

### Code Splitting

Future optimization:
```typescript
// Lazy load premium features
const PremiumGrid = lazy(() => import('./components/PremiumGrid'));
```

### Memoization

Use React.memo for expensive components:
```typescript
export const SudokuCell = React.memo<SudokuCellProps>(({ ... }) => {
  // Component logic
});
```

## Git Workflow

### Branch Strategy

- `main`: Production-ready code
- `develop`: Integration branch
- `feature/*`: New features
- `bugfix/*`: Bug fixes
- `hotfix/*`: Urgent production fixes

### Commit Messages

Follow conventional commits:
```
feat: add 12×12 grid support
fix: correct box validation for 6×6 grids
docs: update deployment guide
style: improve mobile responsiveness
refactor: optimize puzzle generation
test: add validation tests
chore: update dependencies
```

### Pull Request Process

1. Create feature branch from `develop`
2. Implement feature with tests
3. Ensure `npm run lint` passes
4. Create PR with description
5. Request review
6. Merge after approval

## Debugging

### Common Issues

**Puzzle generation hangs:**
- Check backtracking termination conditions
- Ensure random number generation is working
- Verify box dimension calculations

**Timer not updating:**
- Check useEffect dependencies
- Verify setInterval cleanup
- Ensure gameState updates trigger re-render

**Grid layout breaks:**
- Check CSS grid template matches GridSize
- Verify box borders align with boxes
- Test on different screen sizes

### Debug Tools

```typescript
// Enable debug logging
const DEBUG = import.meta.env.DEV;

if (DEBUG) {
  console.log('Game state:', gameState);
  console.log('Grid:', grid);
}
```

## IDE Setup (VS Code)

### Recommended Extensions

- ESLint
- Prettier
- TypeScript Vue Plugin (Volar)
- Error Lens
- Auto Rename Tag
- CSS Peek

### Settings

```json
{
  "editor.formatOnSave": true,
  "editor.defaultFormatter": "esbenp.prettier-vscode",
  "editor.codeActionsOnSave": {
    "source.fixAll.eslint": true
  },
  "typescript.tsdk": "node_modules/typescript/lib"
}
```

## Future Development

### Phase 2: Backend Integration

Plan for adding backend features:

1. **API Client**: Create `src/api/client.ts`
2. **Auth Context**: Add `src/contexts/AuthContext.tsx`
3. **Protected Routes**: Implement route guards
4. **State Management**: Consider Redux or Zustand for complex state

### Phase 3: AI Hints

Architecture for AI features:

```typescript
// src/services/aiHintService.ts
export async function getHint(
  grid: Cell[][],
  size: GridSize
): Promise<Hint> {
  // Call API
  // Process AI response
  // Return formatted hint
}
```

## Further Reading

- [React Documentation](https://react.dev)
- [TypeScript Documentation](https://www.typescriptlang.org/docs/)
- [Vite Guide](https://vitejs.dev/guide/)
- [AWS CDK Documentation](https://docs.aws.amazon.com/cdk/)
- [Sudoku Algorithm Research](https://en.wikipedia.org/wiki/Sudoku_solving_algorithms)

## Getting Help

- Check existing issues on GitHub
- Read AWS Architecture documentation
- Review deployment guide
- Ask in discussions section
- Contact maintainers

---

Happy coding! 🚀
