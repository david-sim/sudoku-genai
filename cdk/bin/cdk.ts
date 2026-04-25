#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { SudokuGenAIStack } from '../lib/sudoku-genai-stack';

const app = new cdk.App();

new SudokuGenAIStack(app, 'SudokuGenAIStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION || 'us-east-1',
  },
  description: 'Sudoku GenAI - Static website hosting with CloudFront and S3',
});
