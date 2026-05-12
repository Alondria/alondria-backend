# ALONDRIA — Setup Guide

## What's in this folder
- `server.js` — the full backend API
- `.env.example` — template for your secret keys
- `package.json` — dependencies

---

## Step 1 — Install Node.js
Download from nodejs.org and install it.

## Step 2 — Install dependencies
Open terminal, go to this folder, run:
```
npm install
```

## Step 3 — Set up your keys
1. Copy `.env.example` to a new file called `.env`
2. Fill in each key as you get them (Stripe, TikTok, Instagram)

## Step 4 — Get your Stripe keys
1. Go to stripe.com and create an account
2. Go to Dashboard → Developers → API Keys
3. Copy your Secret Key into .env as STRIPE_SECRET_KEY
4. Go to Dashboard → Developers → Webhooks
5. Add endpoint: `https://yourdomain.com/api/payments/webhook`
6. Copy the Webhook Secret into .env as STRIPE_WEBHOOK_SECRET

## Step 5 — Get your TikTok keys
1. Go to developers.tiktok.com
2. Create an app called Alondria
3. Wait for approval (a few days)
4. Copy Client Key and Client Secret into .env

## Step 6 — Get your Instagram token
1. Go to developers.facebook.com
2. Create a Meta app
3. Add Instagram Graph API product
4. Generate a long-lived access token
5. Copy it into .env as INSTAGRAM_ACCESS_TOKEN

## Step 7 — Run the server locally
```
npm run dev
```
Server runs at http://localhost:3001

## Step 8 — Deploy to production
Use Railway (railway.app) — simplest option:
1. Push this folder to GitHub
2. Go to railway.app, connect your GitHub repo
3. Add your .env variables in Railway dashboard
4. Deploy — Railway gives you a live URL

---

## API Endpoints

| Method | Route | What it does |
|--------|-------|--------------|
| POST | /api/analyze | Analyze a TikTok or Instagram link |
| POST | /api/odds | Calculate odds for a prediction |
| POST | /api/bets/place | Place a bet |
| GET | /api/bets/:userId | Get user's bets |
| GET | /api/user/:userId | Get user profile + loyalty tier |
| POST | /api/payments/deposit | Create Stripe payment intent |
| POST | /api/payments/webhook | Stripe webhook for confirming payments |
| POST | /api/payments/payout | Process withdrawal |
| GET | /api/leaderboard | Get top predictors |

---

## How auto-settlement works
Every 5 minutes, the server checks all active bets that have expired.
For each expired bet it re-fetches the current view count from the platform.
If views hit the target → user wins and gets paid.
If not → user gets their loss-back percentage returned.
This happens automatically with no manual work needed.
