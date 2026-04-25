# Quick Start Guide

Get up and running with Sudoku GenAI in 5 minutes! ⚡

## Local Development (5 minutes)

### Step 1: Prerequisites
Make sure you have installed:
- ✅ Node.js 18+ ([Download](https://nodejs.org/))
- ✅ Git ([Download](https://git-scm.com/))

### Step 2: Clone and Install
```bash
# Clone the repository
git clone https://github.com/yourusername/sudoku-genai.git
cd sudoku-genai

# Install dependencies
npm install
```

### Step 3: Run!
```bash
npm run dev
```

🎉 Open http://localhost:3000 in your browser!

## Try It Out

1. **Choose a grid size** (4×4, 6×6, or 9×9)
2. **Select difficulty** (for 9×9: Easy or Hard)
3. **Click "Start Game"**
4. **Play!**
   - Click cells to select them
   - Type numbers to fill cells
   - Fixed cells (pre-filled) can't be changed
5. **Use controls:**
   - **New Game**: Go back to setup
   - **Reset**: Clear your entries
   - **Check Solution**: Validate your answer

## Deploy to AWS (30 minutes)

### Prerequisites
- AWS Account
- AWS CLI configured

### Quick Deploy
```bash
# Build the app
npm run build

# Deploy infrastructure
cd cdk
npm install
npx cdk bootstrap  # First time only
npx cdk deploy

# Your website URL will be printed!
```

## What's Included?

### ✅ Current Features
- 🎯 Multiple grid sizes (4×4, 6×6, 9×9)
- 🎚️ Difficulty levels (Easy, Hard)
- ⏱️ Timer
- ✅ Solution validation
- 🔄 Reset functionality
- 📱 Mobile responsive
- 🌓 Dark mode

### 🔮 Coming Soon (Premium)
- ⭐ 12×12 and 16×16 grids
- 🤖 AI-powered hints
- 👤 User accounts
- 💾 Save games
- 📊 Statistics

## Project Structure

```
sudoku-genai/
├── src/                 # React app source
│   ├── components/      # UI components
│   ├── *.ts            # Game logic
│   └── App.tsx         # Main app
├── cdk/                # AWS infrastructure
├── docs/               # Documentation
└── package.json        # Dependencies
```

## Useful Commands

```bash
# Development
npm run dev              # Start dev server
npm run build            # Build for production
npm run preview          # Preview build
npm run lint             # Check code quality

# Deployment
cd cdk
npm run deploy           # Deploy to AWS
npm run diff             # Preview changes
```

## Need Help?

- 📖 [Full README](../README.md)
- 🏗️ [AWS Architecture](AWS_ARCHITECTURE.md)
- 🚀 [Deployment Guide](DEPLOYMENT.md)
- 💻 [Development Guide](DEVELOPMENT.md)
- ⭐ [Premium Features](PREMIUM_FEATURES.md)

## Common Issues

**Port 3000 already in use?**
```bash
# Windows
netstat -ano | findstr :3000
taskkill /PID <PID> /F

# Mac/Linux
lsof -ti:3000 | xargs kill
```

**Build fails?**
```bash
# Clear cache and reinstall
rm -rf node_modules package-lock.json
npm install
```

**AWS deployment fails?**
- Make sure AWS CLI is configured: `aws configure`
- Check you're in the right region
- Ensure you have proper IAM permissions

## Architecture Overview

```
User Browser
    ↓
CloudFront CDN (Global)
    ↓
S3 Static Website
    ↓
React SPA (Client-side game logic)
```

**Future:**
```
React App → API Gateway → Lambda → DynamoDB
                              ↓
                          Bedrock AI
```

## Next Steps

1. ✅ Play some games locally
2. ✅ Customize the UI (edit CSS files)
3. ✅ Deploy to AWS
4. ✅ Add a custom domain (optional)
5. 🔮 Plan Phase 2 features

## Estimated Costs

**Phase 1 (Current):**
- 10,000 users/month: **~$10/month**
- 100,000 users/month: **~$50/month**

**Phase 2 (Premium):**
- Revenue potential: **$10,000+/month**
- Net profit: **$9,800+/month**

See [AWS Architecture](AWS_ARCHITECTURE.md) for details.

## Tech Stack Summary

- ⚛️ React 18 + TypeScript
- ⚡ Vite (Fast build tool)
- ☁️ AWS S3 + CloudFront
- 🏗️ AWS CDK (Infrastructure as Code)
- 🎨 CSS3 (Responsive + Dark mode)

## Support

- 🐛 [Open an Issue](https://github.com/yourusername/sudoku-genai/issues)
- 💬 [Discussions](https://github.com/yourusername/sudoku-genai/discussions)
- 📧 Email: support@yourdomain.com

---

**Happy Sudoku solving! 🎮**
