# Deployment Guide for Sudoku GenAI

This guide provides step-by-step instructions for deploying the Sudoku GenAI application to AWS.

## Prerequisites

Before you begin, ensure you have:

1. **AWS Account**: Create one at https://aws.amazon.com
2. **AWS CLI**: Install from https://aws.amazon.com/cli/
3. **Node.js**: Version 18.x or higher
4. **AWS CDK**: Install globally with `npm install -g aws-cdk`
5. **Git**: For version control

## Deployment Options

### Option 1: Automated Deployment with AWS CDK (Recommended)

#### Step 1: Configure AWS Credentials

```bash
aws configure
```

Enter your:
- AWS Access Key ID
- AWS Secret Access Key
- Default region (e.g., `us-east-1`)
- Default output format (e.g., `json`)

#### Step 2: Build the Application

```bash
# From project root
npm install
npm run build
```

#### Step 3: Bootstrap CDK (First Time Only)

```bash
cd cdk
npm install
cdk bootstrap aws://YOUR-ACCOUNT-ID/us-east-1
```

Replace `YOUR-ACCOUNT-ID` with your AWS account ID.

#### Step 4: Deploy Infrastructure

```bash
# Preview changes
cdk diff

# Deploy
cdk deploy
```

The CDK will:
- Create an S3 bucket for hosting
- Set up a CloudFront distribution
- Configure proper security settings
- Deploy your application files
- Output the website URL

#### Step 5: Access Your Website

After deployment, CDK will output:
```
Outputs:
SudokuGenAIStack.WebsiteURL = https://d111111abcdef8.cloudfront.net
```

Visit this URL to see your live application!

### Option 2: Manual Deployment

#### Step 1: Create S3 Bucket

```bash
# Create bucket (replace YOUR-UNIQUE-BUCKET-NAME)
aws s3 mb s3://sudoku-genai-YOUR-UNIQUE-BUCKET-NAME

# Enable static website hosting
aws s3 website s3://sudoku-genai-YOUR-UNIQUE-BUCKET-NAME \
  --index-document index.html \
  --error-document index.html
```

#### Step 2: Build and Upload

```bash
# Build the application
npm run build

# Upload files to S3
aws s3 sync dist/ s3://sudoku-genai-YOUR-UNIQUE-BUCKET-NAME/ \
  --delete \
  --cache-control "public,max-age=31536000"

# Update index.html with no-cache
aws s3 cp dist/index.html s3://sudoku-genai-YOUR-UNIQUE-BUCKET-NAME/index.html \
  --cache-control "no-cache"
```

#### Step 3: Create CloudFront Distribution

1. Go to AWS Console → CloudFront
2. Click "Create Distribution"
3. Configure:
   - **Origin Domain**: Select your S3 bucket
   - **Origin Access**: Legacy access identities → Create new OAI
   - **Viewer Protocol Policy**: Redirect HTTP to HTTPS
   - **Compress Objects**: Yes
   - **Default Root Object**: index.html

4. Add Custom Error Responses:
   - HTTP Error Code: 403 → Response: 200, Path: /index.html
   - HTTP Error Code: 404 → Response: 200, Path: /index.html

5. Click "Create Distribution"

#### Step 4: Update S3 Bucket Policy

After CloudFront is created, update your S3 bucket policy to allow CloudFront access:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowCloudFrontOAI",
      "Effect": "Allow",
      "Principal": {
        "AWS": "arn:aws:iam::cloudfront:user/CloudFront Origin Access Identity YOUR-OAI-ID"
      },
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::sudoku-genai-YOUR-UNIQUE-BUCKET-NAME/*"
    }
  ]
}
```

#### Step 5: Access Your Website

Wait 10-15 minutes for CloudFront to deploy, then access your distribution URL:
```
https://d111111abcdef8.cloudfront.net
```

### Option 3: GitHub Actions CI/CD

#### Step 1: Set Up Repository Secrets

In your GitHub repository, go to Settings → Secrets and variables → Actions, and add:

```
AWS_ACCESS_KEY_ID: Your AWS access key
AWS_SECRET_ACCESS_KEY: Your AWS secret key
S3_BUCKET_NAME: your-bucket-name
CLOUDFRONT_DISTRIBUTION_ID: E1234567890ABC
WEBSITE_URL: https://your-cloudfront-url.cloudfront.net
```

#### Step 2: Push to Main Branch

```bash
git add .
git commit -m "Initial deployment"
git push origin main
```

GitHub Actions will automatically:
1. Run tests and linting
2. Build the application
3. Deploy to S3
4. Invalidate CloudFront cache
5. Notify you of deployment status

## Custom Domain Setup (Optional)

### Step 1: Request SSL Certificate

```bash
# Request certificate in us-east-1 (required for CloudFront)
aws acm request-certificate \
  --domain-name sudoku.yourdomain.com \
  --validation-method DNS \
  --region us-east-1
```

### Step 2: Validate Certificate

1. Go to AWS Console → Certificate Manager
2. Click on your certificate
3. Add the CNAME records to your DNS provider
4. Wait for validation (usually 5-30 minutes)

### Step 3: Create Route 53 Hosted Zone (Optional)

If using Route 53 for DNS:

```bash
aws route53 create-hosted-zone \
  --name yourdomain.com \
  --caller-reference $(date +%s)
```

Update your domain registrar with the Route 53 nameservers.

### Step 4: Update CDK Stack

Edit `cdk/bin/cdk.ts`:

```typescript
new SudokuGenAIStack(app, 'SudokuGenAIStack', {
  domainName: 'sudoku.yourdomain.com',
  certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/your-cert-id',
});
```

Redeploy:

```bash
cd cdk
cdk deploy
```

## Updating the Application

### Using CDK

```bash
# Build new version
npm run build

# Deploy (will automatically update S3 and invalidate CloudFront)
cd cdk
cdk deploy
```

### Manual Update

```bash
# Build
npm run build

# Upload to S3
aws s3 sync dist/ s3://your-bucket-name/ --delete

# Invalidate CloudFront cache
aws cloudfront create-invalidation \
  --distribution-id E1234567890ABC \
  --paths "/*"
```

### Using GitHub Actions

Simply push to main branch:

```bash
git add .
git commit -m "Update application"
git push origin main
```

## Rollback Procedure

### Using S3 Versioning

If you enabled S3 versioning:

```bash
# List object versions
aws s3api list-object-versions \
  --bucket your-bucket-name \
  --prefix index.html

# Restore previous version
aws s3api copy-object \
  --copy-source your-bucket-name/index.html?versionId=VERSION-ID \
  --bucket your-bucket-name \
  --key index.html

# Invalidate CloudFront
aws cloudfront create-invalidation \
  --distribution-id E1234567890ABC \
  --paths "/*"
```

### Using CDK

```bash
# Revert to previous commit
git log --oneline
git checkout COMMIT-HASH

# Rebuild and deploy
npm run build
cd cdk
cdk deploy

# Return to main branch
git checkout main
```

## Monitoring and Troubleshooting

### Check CloudFront Distribution Status

```bash
aws cloudfront get-distribution \
  --id E1234567890ABC \
  --query 'Distribution.Status'
```

### View CloudFront Logs

Enable logging in CloudFront console, then:

```bash
# Download logs
aws s3 sync s3://your-logs-bucket/ ./cloudfront-logs/
```

### Check S3 Bucket Contents

```bash
aws s3 ls s3://your-bucket-name/ --recursive
```

### Test CloudFront Cache

```bash
# First request (MISS)
curl -I https://your-cloudfront-url.cloudfront.net

# Second request (HIT)
curl -I https://your-cloudfront-url.cloudfront.net
```

Look for `X-Cache: Hit from cloudfront` header.

## Cost Optimization Tips

1. **Enable CloudFront Compression**: Reduces bandwidth costs
2. **Set Appropriate Cache TTLs**: Reduces origin requests
3. **Use S3 Intelligent-Tiering**: For infrequently accessed objects
4. **Monitor with CloudWatch**: Set up cost alerts
5. **Use CloudFront Reserved Capacity**: For predictable traffic

## Security Best Practices

1. **Enable S3 Bucket Versioning**: For easy rollback
2. **Use CloudFront OAI**: Prevent direct S3 access
3. **Enable CloudFront Logging**: For audit trails
4. **Set Security Headers**: Via CloudFront Response Headers Policy
5. **Use AWS WAF**: For advanced protection (if needed)
6. **Regular Security Updates**: Keep dependencies updated

## Troubleshooting Common Issues

### Issue: 403 Forbidden Error

**Solution**: Check S3 bucket policy allows CloudFront OAI access

### Issue: Changes Not Appearing

**Solution**: Invalidate CloudFront cache:
```bash
aws cloudfront create-invalidation \
  --distribution-id E1234567890ABC \
  --paths "/*"
```

### Issue: HTTPS Not Working

**Solution**: Ensure ACM certificate is in us-east-1 region and validated

### Issue: SPA Routes Return 404

**Solution**: Set up CloudFront error responses (403/404 → 200 + /index.html)

### Issue: Slow First Load

**Solution**: 
- Enable CloudFront compression
- Optimize bundle size
- Use code splitting

## Support

For deployment issues:
1. Check CloudWatch Logs
2. Review AWS documentation
3. Open an issue on GitHub
4. Contact AWS Support

## Next Steps

After successful deployment:

1. ✅ Set up monitoring with CloudWatch
2. ✅ Configure custom domain (optional)
3. ✅ Enable CloudFront logging
4. ✅ Set up cost alerts
5. ✅ Configure CI/CD with GitHub Actions
6. ✅ Plan Phase 2 backend implementation

---

Need help? Check the [AWS Architecture Documentation](AWS_ARCHITECTURE.md) or open an issue on GitHub.
