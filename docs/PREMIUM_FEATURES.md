# Premium Features Architecture

This document outlines the technical implementation plan for premium features including larger grid sizes (12×12, 16×16) and AI-powered hints.

## Overview

Premium features will be implemented in Phase 2 and Phase 3, requiring backend infrastructure with user authentication, payment processing, and AI integration.

## Phase 2: Premium Grid Sizes

### Features
- 12×12 Sudoku puzzles
- 16×16 Sudoku puzzles
- User authentication
- Subscription management
- Payment processing

### Technical Architecture

#### Frontend Changes

**1. Update Type Definitions**
```typescript
// src/types.ts
export type GridSize = 4 | 6 | 9 | 12 | 16;
export type SubscriptionTier = 'free' | 'premium';

export interface User {
  id: string;
  email: string;
  subscriptionTier: SubscriptionTier;
  subscriptionExpiry?: Date;
}
```

**2. Authentication Context**
```typescript
// src/contexts/AuthContext.tsx
import { createContext, useContext, useState } from 'react';
import { User } from '../types';

interface AuthContextType {
  user: User | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  signup: (email: string, password: string) => Promise<void>;
}

export const AuthContext = createContext<AuthContextType | null>(null);
```

**3. Protected Routes**
```typescript
// src/components/ProtectedRoute.tsx
export const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  
  if (!user?.subscriptionTier || user.subscriptionTier === 'free') {
    return <Navigate to="/upgrade" />;
  }
  
  return <>{children}</>;
};
```

**4. Subscription Page**
```typescript
// src/pages/Subscription.tsx
export const SubscriptionPage: React.FC = () => {
  return (
    <div className="subscription-page">
      <h1>Upgrade to Premium</h1>
      <div className="pricing-cards">
        <PricingCard
          tier="free"
          price="$0/month"
          features={['4×4, 6×6, 9×9 grids', 'Basic gameplay']}
        />
        <PricingCard
          tier="premium"
          price="$9.99/month"
          features={[
            'All free features',
            '12×12 and 16×16 grids',
            'AI-powered hints',
            'Advanced statistics',
            'No ads'
          ]}
          highlighted
        />
      </div>
      <StripeCheckoutButton />
    </div>
  );
};
```

#### Backend Infrastructure

**1. API Architecture**

```
API Gateway
├── /auth
│   ├── POST /signup
│   ├── POST /login
│   ├── POST /logout
│   └── POST /refresh
├── /user
│   ├── GET /profile
│   └── PUT /profile
├── /subscription
│   ├── GET /status
│   ├── POST /create-checkout
│   └── POST /webhook (Stripe)
└── /game
    ├── POST /generate
    └── POST /validate
```

**2. Lambda Functions**

```typescript
// lambda/auth/signup.ts
export const handler = async (event: APIGatewayProxyEvent) => {
  const { email, password } = JSON.parse(event.body);
  
  // Create Cognito user
  const cognitoUser = await cognito.signUp({
    Username: email,
    Password: password,
    UserAttributes: [
      { Name: 'email', Value: email }
    ]
  });
  
  // Create DynamoDB user record
  await dynamodb.put({
    TableName: 'Users',
    Item: {
      userId: cognitoUser.UserSub,
      email,
      subscriptionTier: 'free',
      createdAt: new Date().toISOString()
    }
  });
  
  return {
    statusCode: 200,
    body: JSON.stringify({ message: 'User created successfully' })
  };
};
```

```typescript
// lambda/subscription/createCheckout.ts
import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

export const handler = async (event: APIGatewayProxyEvent) => {
  const userId = event.requestContext.authorizer?.claims.sub;
  
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [{
      price: process.env.STRIPE_PRICE_ID,
      quantity: 1,
    }],
    success_url: `${process.env.FRONTEND_URL}/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${process.env.FRONTEND_URL}/subscription`,
    client_reference_id: userId,
  });
  
  return {
    statusCode: 200,
    body: JSON.stringify({ sessionId: session.id })
  };
};
```

```typescript
// lambda/subscription/webhook.ts
export const handler = async (event: APIGatewayProxyEvent) => {
  const sig = event.headers['stripe-signature'];
  const stripeEvent = stripe.webhooks.constructEvent(
    event.body,
    sig,
    process.env.STRIPE_WEBHOOK_SECRET!
  );
  
  switch (stripeEvent.type) {
    case 'checkout.session.completed':
      await handleCheckoutComplete(stripeEvent.data.object);
      break;
    case 'customer.subscription.deleted':
      await handleSubscriptionCanceled(stripeEvent.data.object);
      break;
  }
  
  return { statusCode: 200, body: JSON.stringify({ received: true }) };
};

async function handleCheckoutComplete(session: Stripe.Checkout.Session) {
  const userId = session.client_reference_id;
  
  await dynamodb.update({
    TableName: 'Users',
    Key: { userId },
    UpdateExpression: 'SET subscriptionTier = :tier, subscriptionExpiry = :expiry',
    ExpressionAttributeValues: {
      ':tier': 'premium',
      ':expiry': new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
    }
  });
}
```

**3. DynamoDB Schema**

```typescript
// Users Table
interface UserRecord {
  userId: string; // Partition Key (Cognito Sub)
  email: string;
  subscriptionTier: 'free' | 'premium';
  subscriptionExpiry?: string; // ISO date
  stripeCustomerId?: string;
  createdAt: string;
  updatedAt: string;
}

// GameHistory Table
interface GameRecord {
  userId: string; // Partition Key
  gameId: string; // Sort Key (timestamp-uuid)
  size: number;
  difficulty?: string;
  startTime: string;
  endTime?: string;
  completed: boolean;
  grid: Cell[][];
}

// AIUsage Table
interface AIUsageRecord {
  userId: string; // Partition Key
  month: string; // Sort Key (YYYY-MM)
  hintsUsed: number;
  tokensConsumed: number;
  cost: number;
}
```

**4. CDK Stack Updates**

```typescript
// cdk/lib/premium-features-stack.ts
export class PremiumFeaturesStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // DynamoDB Tables
    const usersTable = new dynamodb.Table(this, 'UsersTable', {
      partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecovery: true,
    });

    const gameHistoryTable = new dynamodb.Table(this, 'GameHistoryTable', {
      partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'gameId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
    });

    // Cognito User Pool
    const userPool = new cognito.UserPool(this, 'UserPool', {
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      passwordPolicy: {
        minLength: 8,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
      },
      standardAttributes: {
        email: { required: true, mutable: false },
      },
    });

    const userPoolClient = userPool.addClient('WebClient', {
      authFlows: {
        userPassword: true,
        userSrp: true,
      },
    });

    // API Gateway
    const api = new apigateway.RestApi(this, 'SudokuAPI', {
      restApiName: 'Sudoku GenAI API',
      deployOptions: {
        stageName: 'prod',
        throttlingRateLimit: 100,
        throttlingBurstLimit: 200,
      },
    });

    // Cognito Authorizer
    const authorizer = new apigateway.CognitoUserPoolsAuthorizer(this, 'Authorizer', {
      cognitoUserPools: [userPool],
    });

    // Lambda functions and API routes
    // ... (implementation continues)
  }
}
```

## Phase 3: AI-Powered Hints

### Features
- Context-aware hints
- Strategy explanations
- Step-by-step guidance
- Learning mode

### AI Integration Options

#### Option 1: Amazon Bedrock (Recommended)

**Advantages:**
- Fully managed
- Multiple models (Claude, Llama, etc.)
- Pay-per-use
- AWS integration

**Implementation:**
```typescript
// lambda/ai/getHint.ts
import {
  BedrockRuntimeClient,
  InvokeModelCommand,
} from '@aws-sdk/client-bedrock-runtime';

const client = new BedrockRuntimeClient({ region: 'us-east-1' });

export const handler = async (event: APIGatewayProxyEvent) => {
  const { grid, size } = JSON.parse(event.body);
  const userId = event.requestContext.authorizer?.claims.sub;
  
  // Check premium status
  const user = await getUser(userId);
  if (user.subscriptionTier !== 'premium') {
    return {
      statusCode: 403,
      body: JSON.stringify({ error: 'Premium subscription required' })
    };
  }
  
  // Analyze grid and create prompt
  const prompt = createHintPrompt(grid, size);
  
  // Call Bedrock
  const response = await client.send(
    new InvokeModelCommand({
      modelId: 'anthropic.claude-3-sonnet-20240229-v1:0',
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({
        anthropic_version: 'bedrock-2023-05-31',
        max_tokens: 500,
        messages: [
          {
            role: 'user',
            content: prompt,
          },
        ],
      }),
    })
  );
  
  const result = JSON.parse(new TextDecoder().decode(response.body));
  const hint = parseHint(result.content[0].text);
  
  // Track usage
  await trackAIUsage(userId, result.usage.input_tokens + result.usage.output_tokens);
  
  return {
    statusCode: 200,
    body: JSON.stringify({ hint })
  };
};

function createHintPrompt(grid: number[][], size: number): string {
  return `You are a Sudoku expert. Analyze this ${size}×${size} Sudoku puzzle and provide a helpful hint.

Current grid:
${gridToString(grid)}

Provide:
1. Which cell to focus on (row, column)
2. What strategy to use
3. Why this move is logical
4. What number should go there

Be concise and educational. Format as JSON:
{
  "cell": {"row": N, "col": N},
  "strategy": "strategy name",
  "explanation": "why this works",
  "number": N
}`;
}
```

#### Option 2: OpenAI API

**Implementation:**
```typescript
// lambda/ai/getHint.ts
import OpenAI from 'openai';

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

export const handler = async (event: APIGatewayProxyEvent) => {
  const { grid, size } = JSON.parse(event.body);
  
  const completion = await openai.chat.completions.create({
    model: 'gpt-4-turbo-preview',
    messages: [
      {
        role: 'system',
        content: 'You are a Sudoku expert providing helpful hints.',
      },
      {
        role: 'user',
        content: createHintPrompt(grid, size),
      },
    ],
    response_format: { type: 'json_object' },
    max_tokens: 500,
  });
  
  const hint = JSON.parse(completion.choices[0].message.content!);
  
  return {
    statusCode: 200,
    body: JSON.stringify({ hint })
  };
};
```

### AI Hint UI

```typescript
// src/components/AIHintPanel.tsx
export const AIHintPanel: React.FC<{ grid: Cell[][], size: GridSize }> = ({
  grid,
  size,
}) => {
  const [hint, setHint] = useState<Hint | null>(null);
  const [loading, setLoading] = useState(false);
  const { user } = useAuth();
  
  const getHint = async () => {
    if (user?.subscriptionTier !== 'premium') {
      // Show upgrade prompt
      return;
    }
    
    setLoading(true);
    try {
      const response = await fetch(`${API_URL}/game/hint`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${await getIdToken()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ grid, size }),
      });
      
      const data = await response.json();
      setHint(data.hint);
    } catch (error) {
      console.error('Failed to get hint:', error);
    } finally {
      setLoading(false);
    }
  };
  
  return (
    <div className="ai-hint-panel">
      <button onClick={getHint} disabled={loading}>
        {loading ? '🤔 Thinking...' : '💡 Get AI Hint'}
      </button>
      
      {hint && (
        <div className="hint-content">
          <h3>Strategy: {hint.strategy}</h3>
          <p>Focus on cell ({hint.cell.row + 1}, {hint.cell.col + 1})</p>
          <p>{hint.explanation}</p>
          <button onClick={() => applyHint(hint)}>
            Apply Hint
          </button>
        </div>
      )}
    </div>
  );
};
```

## Cost Analysis

### Monthly Cost Breakdown (Phase 2 + 3)

**Assumptions:**
- 10,000 free users
- 1,000 premium users ($9.99/month each)
- Average 50 games/user/month
- 10% of premium users use AI hints
- Average 5 hints per premium user

**AWS Services:**
- **S3 + CloudFront**: $10
- **API Gateway**: 550K requests × $3.50/million = $1.93
- **Lambda**: 550K invocations × $0.20/million = $0.11
- **Lambda compute**: $15
- **DynamoDB**: $5
- **Cognito**: 11,000 MAU × $0.0055 = $60.50
- **Bedrock (Claude)**: 100 users × 5 hints × (300 input + 200 output tokens) × $0.003/1K = $0.75

**Third-Party:**
- **Stripe**: 1,000 × $9.99 × 2.9% + $0.30 = $289.71 + $300 = $589.71

**Total Monthly Cost:** ~$93

**Revenue:** 1,000 × $9.99 = $9,990

**Net Profit:** $9,897/month

## Implementation Roadmap

### Phase 2.1: Authentication (Week 1-2)
- [ ] Set up Cognito User Pool
- [ ] Implement auth context and hooks
- [ ] Create login/signup pages
- [ ] Add protected routes

### Phase 2.2: Payment Integration (Week 3-4)
- [ ] Set up Stripe account
- [ ] Implement subscription page
- [ ] Create webhook handlers
- [ ] Test payment flow

### Phase 2.3: Premium Grids (Week 5-6)
- [ ] Extend generator for 12×12 and 16×16
- [ ] Update UI for larger grids
- [ ] Add premium checks
- [ ] Test on various devices

### Phase 2.4: Backend API (Week 7-8)
- [ ] Deploy Lambda functions
- [ ] Set up API Gateway
- [ ] Configure DynamoDB tables
- [ ] Test end-to-end

### Phase 3.1: AI Integration (Week 9-10)
- [ ] Set up Bedrock access
- [ ] Implement hint generation
- [ ] Create hint UI component
- [ ] Add usage tracking

### Phase 3.2: Advanced Features (Week 11-12)
- [ ] Strategy explanations
- [ ] Learning mode
- [ ] Stats dashboard
- [ ] Performance optimization

## Security Considerations

### Authentication
- Use Cognito JWT tokens
- Implement token refresh
- Secure token storage (httpOnly cookies)
- Rate limiting on auth endpoints

### Payment Security
- Never store card details
- Verify webhook signatures
- Use HTTPS only
- Implement fraud detection

### API Security
- Validate all inputs
- Implement rate limiting
- Use AWS WAF for protection
- Encrypt sensitive data at rest

### AI Security
- Validate grid inputs
- Limit token usage
- Cache common hints
- Monitor for abuse

## Testing Strategy

### Unit Tests
- Sudoku generation for all sizes
- Payment webhook handlers
- AI prompt creation
- User authentication flow

### Integration Tests
- Complete user registration
- Subscription purchase flow
- AI hint generation
- Game save/load

### Performance Tests
- Load testing API endpoints
- Stress testing AI endpoints
- Database query optimization
- CDN cache effectiveness

## Monitoring and Analytics

### CloudWatch Metrics
- API request count
- Lambda execution time
- Error rates
- DynamoDB throttling

### Custom Metrics
- User signups per day
- Subscription conversion rate
- AI hint usage
- Average game completion time

### Alerts
- High error rates (> 1%)
- High latency (> 2s p99)
- Failed payments
- Unusual AI costs

## Conclusion

The premium features architecture provides a scalable, secure, and cost-effective solution for monetizing the Sudoku application. The phased approach allows for iterative development and validation of each feature before moving to the next.

---

For implementation details, see:
- [AWS Architecture](AWS_ARCHITECTURE.md)
- [Deployment Guide](DEPLOYMENT.md)
- [Development Guide](DEVELOPMENT.md)
