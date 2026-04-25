#!/usr/bin/env node

/**
 * Setup Verification Script
 * Checks if the Sudoku GenAI project is properly configured
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  bold: '\x1b[1m',
};

function log(message, color = colors.reset) {
  console.log(`${color}${message}${colors.reset}`);
}

function checkFile(filePath, description) {
  const fullPath = path.join(process.cwd(), filePath);
  if (fs.existsSync(fullPath)) {
    log(`✓ ${description}`, colors.green);
    return true;
  } else {
    log(`✗ ${description} - Missing: ${filePath}`, colors.red);
    return false;
  }
}

function checkCommand(command, description) {
  try {
    execSync(command, { stdio: 'ignore' });
    log(`✓ ${description}`, colors.green);
    return true;
  } catch {
    log(`✗ ${description} - Please install it`, colors.red);
    return false;
  }
}

function checkDirectory(dirPath, description) {
  const fullPath = path.join(process.cwd(), dirPath);
  if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
    const files = fs.readdirSync(fullPath);
    log(`✓ ${description} (${files.length} files)`, colors.green);
    return true;
  } else {
    log(`✗ ${description} - Missing: ${dirPath}`, colors.red);
    return false;
  }
}

async function main() {
  log('\n=================================', colors.bold);
  log('  Sudoku GenAI Setup Verification', colors.bold);
  log('=================================\n', colors.bold);

  let allChecks = true;

  // Check Node.js and npm
  log('Prerequisites:', colors.blue + colors.bold);
  allChecks &= checkCommand('node --version', 'Node.js is installed');
  allChecks &= checkCommand('npm --version', 'npm is installed');
  allChecks &= checkCommand('git --version', 'Git is installed');
  console.log();

  // Check project structure
  log('Project Structure:', colors.blue + colors.bold);
  allChecks &= checkFile('package.json', 'package.json exists');
  allChecks &= checkFile('tsconfig.json', 'TypeScript config exists');
  allChecks &= checkFile('vite.config.ts', 'Vite config exists');
  allChecks &= checkFile('index.html', 'index.html exists');
  allChecks &= checkDirectory('src', 'src/ directory exists');
  allChecks &= checkDirectory('src/components', 'src/components/ directory exists');
  console.log();

  // Check source files
  log('Core Files:', colors.blue + colors.bold);
  allChecks &= checkFile('src/main.tsx', 'main.tsx');
  allChecks &= checkFile('src/App.tsx', 'App.tsx');
  allChecks &= checkFile('src/types.ts', 'types.ts');
  allChecks &= checkFile('src/sudokuGenerator.ts', 'Sudoku generator');
  allChecks &= checkFile('src/sudokuSolver.ts', 'Sudoku solver');
  console.log();

  // Check components
  log('Components:', colors.blue + colors.bold);
  allChecks &= checkFile('src/components/GameSetup.tsx', 'GameSetup component');
  allChecks &= checkFile('src/components/SudokuGrid.tsx', 'SudokuGrid component');
  allChecks &= checkFile('src/components/SudokuCell.tsx', 'SudokuCell component');
  allChecks &= checkFile('src/components/GameControls.tsx', 'GameControls component');
  console.log();

  // Check AWS infrastructure
  log('AWS Infrastructure:', colors.blue + colors.bold);
  allChecks &= checkDirectory('cdk', 'CDK directory exists');
  allChecks &= checkFile('cdk/package.json', 'CDK package.json');
  allChecks &= checkFile('cdk/bin/cdk.ts', 'CDK entry point');
  allChecks &= checkFile('cdk/lib/sudoku-genai-stack.ts', 'CDK stack definition');
  console.log();

  // Check documentation
  log('Documentation:', colors.blue + colors.bold);
  allChecks &= checkFile('README.md', 'README.md');
  allChecks &= checkFile('docs/QUICKSTART.md', 'Quick Start Guide');
  allChecks &= checkFile('docs/AWS_ARCHITECTURE.md', 'AWS Architecture');
  allChecks &= checkFile('docs/DEPLOYMENT.md', 'Deployment Guide');
  allChecks &= checkFile('docs/DEVELOPMENT.md', 'Development Guide');
  console.log();

  // Check if dependencies are installed
  log('Dependencies:', colors.blue + colors.bold);
  if (fs.existsSync('node_modules')) {
    log('✓ node_modules exists', colors.green);
    
    // Check for key dependencies
    const checkDep = (dep) => {
      const depPath = path.join(process.cwd(), 'node_modules', dep);
      return fs.existsSync(depPath);
    };

    if (checkDep('react')) {
      log('✓ React is installed', colors.green);
    } else {
      log('✗ React not found in node_modules', colors.red);
      allChecks = false;
    }

    if (checkDep('vite')) {
      log('✓ Vite is installed', colors.green);
    } else {
      log('✗ Vite not found in node_modules', colors.red);
      allChecks = false;
    }
  } else {
    log('✗ node_modules not found - Run: npm install', colors.red);
    allChecks = false;
  }
  console.log();

  // Summary
  log('=================================', colors.bold);
  if (allChecks) {
    log('✓ All checks passed!', colors.green + colors.bold);
    log('\nYou\'re ready to go! Next steps:', colors.blue);
    log('  1. Run: npm run dev', colors.reset);
    log('  2. Open: http://localhost:3000', colors.reset);
    log('  3. Deploy: cd cdk && npm run deploy', colors.reset);
  } else {
    log('✗ Some checks failed', colors.red + colors.bold);
    log('\nPlease fix the issues above and run this script again.', colors.yellow);
    log('If dependencies are missing, run: npm install', colors.yellow);
  }
  log('=================================\n', colors.bold);

  process.exit(allChecks ? 0 : 1);
}

main().catch((error) => {
  log(`\n✗ Error: ${error.message}`, colors.red);
  process.exit(1);
});
