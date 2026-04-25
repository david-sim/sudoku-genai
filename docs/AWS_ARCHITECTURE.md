# AWS Technical Architecture for Sudoku GenAI

## Architecture Overview

This document describes the AWS infrastructure architecture for deploying the Sudoku GenAI web application.

## Architecture Diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                          CloudFront (CDN)                            │
│                     Global Content Delivery                          │
└────────────────────────────┬────────────────────────────────────────┘
                             │
                             │ HTTPS
                             │
┌────────────────────────────┴────────────────────────────────────────┐
│                        Amazon S3                                     │
│                   Static Website Hosting                             │
│              (React SPA - HTML, CSS, JS, Assets)                     │
└────────────────────────────┬────────────────────────────────────────┘
                             │
                             │
         ┌───────────────────┴───────────────────┐
         │                                       │
         │                                       │
┌────────▼────────┐                    ┌────────▼────────────┐
│  Route 53       │                    │   AWS Certificate   │
│  DNS Management │                    │   Manager (ACM)     │
│  Custom Domain  │                    │   SSL/TLS Certs     │
└─────────────────┘                    └─────────────────────┘


                    Future Architecture (Premium Features)
┌─────────────────────────────────────────────────────────────────────┐
│                         API Gateway                                  │
│                     REST API Endpoints                               │
└────────────────────────────┬────────────────────────────────────────┘
                             │
         ┌───────────────────┼───────────────────┐
         │                   │                   │
┌────────▼────────┐ ┌────────▼────────┐ ┌───────▼──────────┐
│  AWS Lambda     │ │  Amazon Cognito │ │  Bedrock/OpenAI  │
│  Game Logic API │ │  User Auth      │ │  AI Hints        │
│  Premium Games  │ │  Payment Status │ │  GenAI Features  │
└─────────────────┘ └─────────────────┘ └──────────────────┘
         │                   │
         │                   │
┌────────▼───────────────────▼────────┐
│        Amazon DynamoDB              │
│    User Data & Game State           │
│    - User profiles                  │
│    - Premium status                 │
│    - Game history                   │
│    - AI usage tracking              │
└─────────────────────────────────────┘
```

## Components

### Phase 1: Static Website (Current Implementation)

#### 1. **Amazon S3**
- **Purpose**: Host static website files (HTML, CSS, JavaScript, images)
- **Configuration**:
  - Enable static website hosting
  - Public read access for website files
  - Bucket policy for CloudFront access
  - Versioning enabled for rollback capability
- **Cost**: ~$0.023 per GB storage + $0.09 per GB transfer

#### 2. **Amazon CloudFront**
- **Purpose**: Global content delivery network (CDN)
- **Benefits**:
  - Low latency access worldwide
  - HTTPS/SSL termination
  - DDoS protection via AWS Shield Standard
  - Caching reduces S3 costs
- **Configuration**:
  - Origin: S3 bucket
  - Default cache behavior (TTL: 86400s for assets)
  - Compress objects automatically
  - Security headers
- **Cost**: ~$0.085 per GB for first 10TB

#### 3. **Route 53 (Optional)**
- **Purpose**: DNS management for custom domain
- **Configuration**:
  - Hosted zone for domain
  - A record aliasing to CloudFront distribution
- **Cost**: $0.50 per hosted zone/month + $0.40 per million queries

#### 4. **AWS Certificate Manager (ACM)**
- **Purpose**: Free SSL/TLS certificates
- **Configuration**:
  - Request certificate for domain
  - Automatic renewal
  - Attached to CloudFront distribution
- **Cost**: Free

### Phase 2: Premium Features (Future)

#### 5. **Amazon API Gateway**
- **Purpose**: RESTful API for backend services
- **Endpoints**:
  - `/api/user/profile` - User profile management
  - `/api/game/generate` - Generate premium puzzles (12×12, 16×16)
  - `/api/game/hint` - AI-powered hints
  - `/api/subscription/status` - Check premium status
- **Cost**: $3.50 per million API calls

#### 6. **AWS Lambda**
- **Purpose**: Serverless compute for backend logic
- **Functions**:
  - `generatePuzzle` - Generate large puzzles server-side
  - `validateSolution` - Server-side validation
  - `getAIHint` - Process AI hint requests
  - `manageSubscription` - Handle premium features
- **Runtime**: Node.js 20.x
- **Memory**: 512MB - 1024MB depending on puzzle size
- **Cost**: $0.20 per 1M requests + $0.0000166667 per GB-second

#### 7. **Amazon Cognito**
- **Purpose**: User authentication and authorization
- **Features**:
  - User sign-up/sign-in
  - Email verification
  - Password reset
  - JWT tokens for API access
  - Custom attributes (isPremium, subscriptionTier)
- **Cost**: Free for first 50,000 MAU, then $0.0055 per MAU

#### 8. **Amazon DynamoDB**
- **Purpose**: NoSQL database for user data and game state
- **Tables**:
  - `Users` - User profiles and subscription data
  - `GameHistory` - Saved games and statistics
  - `AIUsage` - Track AI hint usage for billing
- **Configuration**:
  - On-demand billing mode (auto-scaling)
  - Point-in-time recovery enabled
  - Global secondary indexes for queries
- **Cost**: $1.25 per million write requests, $0.25 per million read requests

#### 9. **Amazon Bedrock / OpenAI Integration**
- **Purpose**: AI-powered hints and assistance
- **Features**:
  - Analyze current game state
  - Provide contextual hints
  - Explain solving strategies
- **Integration**: Via Lambda function
- **Cost**: Variable based on model (e.g., Claude: ~$0.008/1K tokens)

#### 10. **AWS Stripe Integration (via Lambda)**
- **Purpose**: Payment processing for premium subscriptions
- **Features**:
  - Subscription management
  - Webhook handling
  - Payment status sync with DynamoDB
- **Cost**: Stripe fees (2.9% + $0.30 per transaction)

## Deployment Strategy

### Continuous Deployment Pipeline

```
Developer → GitHub → GitHub Actions → AWS S3 → CloudFront Invalidation
```

#### GitHub Actions Workflow:
1. Checkout code
2. Install dependencies
3. Run tests and linting
4. Build production bundle
5. Deploy to S3
6. Invalidate CloudFront cache
7. Send deployment notification

## Security Considerations

### Phase 1:
- ✅ HTTPS enforced via CloudFront
- ✅ S3 bucket not publicly accessible (CloudFront OAI)
- ✅ CloudFront signed URLs for protected content (future)
- ✅ Security headers (CSP, X-Frame-Options, etc.)

### Phase 2:
- ✅ API Gateway with AWS WAF for protection
- ✅ JWT authentication via Cognito
- ✅ Rate limiting on API endpoints
- ✅ DynamoDB encryption at rest
- ✅ Lambda execution roles with least privilege
- ✅ VPC for sensitive Lambda functions (if needed)
- ✅ Secrets Manager for API keys (OpenAI, Stripe)

## Scalability

### Current Architecture:
- **Static content**: Auto-scales via CloudFront
- **Global reach**: Edge locations worldwide
- **High availability**: S3 11 9's durability

### Future Architecture:
- **API Gateway**: Handles millions of requests
- **Lambda**: Auto-scales with concurrent executions
- **DynamoDB**: On-demand scaling for unpredictable traffic
- **CloudFront**: Reduces backend load by caching

## Cost Estimation

### Phase 1 (Static Website):
**Monthly costs for 10,000 users:**
- S3 Storage (1GB): $0.023
- S3 Requests: $0.05
- CloudFront (100GB transfer): $8.50
- Route 53 (optional): $1.00
- **Total: ~$10/month**

### Phase 2 (With Premium Features):
**Monthly costs for 10,000 free + 1,000 premium users:**
- Phase 1 costs: $10
- API Gateway (1M requests): $3.50
- Lambda (1M invocations, 512MB, 1s avg): $20
- DynamoDB (1M write, 10M read): $3.75
- Cognito (11,000 MAU): $49.50
- AI Hints (100K requests, ~$8/1K): $20
- **Total: ~$107/month**

Revenue potential (1,000 premium @ $10/month): $10,000/month
Net: $9,893/month

## Disaster Recovery

1. **S3 Versioning**: Enabled for rollback
2. **CloudFront**: Multiple edge locations (automatic failover)
3. **DynamoDB**: Point-in-time recovery (35-day retention)
4. **Backup Strategy**: Daily automated backups to S3
5. **Multi-region**: Consider for high availability (future)

## Monitoring & Logging

1. **CloudWatch**:
   - CloudFront access logs
   - Lambda execution logs
   - API Gateway logs
   - DynamoDB metrics

2. **CloudWatch Alarms**:
   - High error rates
   - Elevated costs
   - Lambda throttling
   - DynamoDB capacity

3. **X-Ray**: Distributed tracing for API requests (Phase 2)

## Compliance

- **GDPR**: User data stored in DynamoDB with deletion capability
- **PCI DSS**: Stripe handles payment data (no card data stored)
- **Data Residency**: CloudFront and S3 support region selection

## Implementation Phases

### Phase 1 (MVP - Current):
✅ React app with static hosting on S3
✅ CloudFront distribution
✅ Client-side game logic
✅ Free tier grids (4×4, 6×6, 9×9)

### Phase 2 (Premium Features):
- User authentication (Cognito)
- Backend API (API Gateway + Lambda)
- Database (DynamoDB)
- Premium grids (12×12, 16×16)
- Payment integration (Stripe)

### Phase 3 (AI Features):
- AI hint system (Bedrock/OpenAI)
- Advanced analytics
- Personalized difficulty
- Learning mode

## Next Steps

1. Set up AWS account and configure credentials
2. Deploy Phase 1 infrastructure using CDK/CloudFormation
3. Configure CI/CD pipeline with GitHub Actions
4. Test and monitor deployment
5. Plan Phase 2 implementation
