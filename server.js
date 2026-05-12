/**
 * ALONDRIA - Backend Server
 * Node.js + Express
 * 
 * SETUP: npm install express stripe cors dotenv uuid node-cron axios
 */

require("dotenv").config();
const express = require("express");
const cors = require("cors");
const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);
const { v4: uuidv4 } = require("uuid");
const cron = require("node-cron");
const axios = require("axios");

const app = express();
app.use(cors());
app.use(express.json());

// ── IN-MEMORY DATABASE (replace with PostgreSQL or MongoDB in production) ──────
const db = {
  users: {},   // { userId: { balance, totalSpent, bets: [] } }
  bets: {},    // { betId: bet }
};

// ── LOYALTY TIERS ─────────────────────────────────────────────────────────────
const LOYALTY_TIERS = [
  { name: "ROOKIE",   minSpent: 0,      lossBack: 50.00 },
  { name: "SILVER",   minSpent: 1000,   lossBack: 52.50 },
  { name: "GOLD",     minSpent: 5000,   lossBack: 55.13 },
  { name: "PLATINUM", minSpent: 10000,  lossBack: 57.88 },
  { name: "DIAMOND",  minSpent: 30000,  lossBack: 60.78 },
  { name: "ELITE",    minSpent: 60000,  lossBack: 63.81 },
  { name: "LEGEND",   minSpent: 120000, lossBack: 67.00 },
];

// ── PLATFORM AVERAGES (views by follower tier) ─────────────────────────────────
const PLATFORM_AVERAGES = {
  tiktok: [
    { maxFollowers: 1000,     avgViews: 200 },
    { maxFollowers: 10000,    avgViews: 1500 },
    { maxFollowers: 50000,    avgViews: 8000 },
    { maxFollowers: 100000,   avgViews: 25000 },
    { maxFollowers: 500000,   avgViews: 120000 },
    { maxFollowers: 1000000,  avgViews: 400000 },
    { maxFollowers: Infinity, avgViews: 1500000 },
  ],
  instagram: [
    { maxFollowers: 1000,     avgViews: 80 },
    { maxFollowers: 10000,    avgViews: 600 },
    { maxFollowers: 50000,    avgViews: 3000 },
    { maxFollowers: 100000,   avgViews: 9000 },
    { maxFollowers: 500000,   avgViews: 45000 },
    { maxFollowers: 1000000,  avgViews: 150000 },
    { maxFollowers: Infinity, avgViews: 600000 },
  ],
};

// ── HELPERS ───────────────────────────────────────────────────────────────────
function getLoyaltyTier(totalSpent) {
  return [...LOYALTY_TIERS].reverse().find(t => totalSpent >= t.minSpent) || LOYALTY_TIERS[0];
}

function getAvgViews(platform, followers) {
  for (const tier of PLATFORM_AVERAGES[platform]) {
    if (followers <= tier.maxFollowers) return tier.avgViews;
  }
  return PLATFORM_AVERAGES[platform].at(-1).avgViews;
}

function calculateOdds(platform, followers, currentViews, targetViews, hoursLeft, videoAgeHours) {
  const avgViews = getAvgViews(platform, followers);
  const currentRate = videoAgeHours > 0 ? currentViews / videoAgeHours : 0;
  const projected = currentViews + currentRate * hoursLeft;
  const baseProbability = Math.min(projected / targetViews, 1);
  const avgProbability = Math.min(avgViews / targetViews, 1);
  const probability = baseProbability * 0.6 + avgProbability * 0.4;
  const clamped = Math.max(0.02, Math.min(0.95, probability));
  const multiplier = parseFloat(Math.max(1.1, Math.min(20, 1 / clamped)).toFixed(2));
  const risk = clamped > 0.6 ? "LOW" : clamped > 0.3 ? "MED" : "HIGH";
  return { probability: clamped, multiplier, risk };
}

function getOrCreateUser(userId) {
  if (!db.users[userId]) {
    db.users[userId] = { userId, balance: 100, totalSpent: 0, bets: [] }; // $100 starting balance
  }
  return db.users[userId];
}

// ── TIKTOK API ────────────────────────────────────────────────────────────────
// Paste your TikTok Client Key & Secret in .env as TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET
async function getTikTokVideoData(videoUrl) {
  try {
    // Step 1: Get access token
    const tokenRes = await axios.post("https://open.tiktokapis.com/v2/oauth/token/", {
      client_key: process.env.TIKTOK_CLIENT_KEY,
      client_secret: process.env.TIKTOK_CLIENT_SECRET,
      grant_type: "client_credentials",
    });
    const accessToken = tokenRes.data.access_token;

    // Step 2: Extract video ID from URL
    // TikTok URLs look like: https://www.tiktok.com/@username/video/1234567890
    const videoIdMatch = videoUrl.match(/video\/(\d+)/);
    if (!videoIdMatch) throw new Error("Invalid TikTok video URL");
    const videoId = videoIdMatch[1];

    // Step 3: Fetch video data
    const videoRes = await axios.get(`https://open.tiktokapis.com/v2/video/query/`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        fields: "id,title,video_description,duration,cover_image_url,embed_link,like_count,comment_count,share_count,view_count,create_time",
        filters: JSON.stringify({ video_ids: [videoId] }),
      },
    });

    const video = videoRes.data.data.videos[0];
    const videoAgeHours = (Date.now() / 1000 - video.create_time) / 3600;

    return {
      platform: "tiktok",
      videoId,
      currentViews: video.view_count,
      likes: video.like_count,
      comments: video.comment_count,
      shares: video.share_count,
      videoAgeHours: parseFloat(videoAgeHours.toFixed(2)),
      followers: null, // TikTok requires user auth to get follower count — use creator marketplace API or approximate
    };
  } catch (err) {
    console.error("TikTok API error:", err.message);
    throw new Error("Failed to fetch TikTok data");
  }
}

// ── INSTAGRAM API ─────────────────────────────────────────────────────────────
// Paste your Instagram Graph API token in .env as INSTAGRAM_ACCESS_TOKEN
async function getInstagramVideoData(videoUrl) {
  try {
    // Extract media ID or shortcode from URL
    // Instagram URLs: https://www.instagram.com/reel/ABC123xyz/
    const shortcodeMatch = videoUrl.match(/\/(reel|p)\/([A-Za-z0-9_-]+)/);
    if (!shortcodeMatch) throw new Error("Invalid Instagram URL");
    const shortcode = shortcodeMatch[2];

    // Use Instagram oEmbed to get basic data (no auth needed)
    const oembedRes = await axios.get(`https://graph.facebook.com/v18.0/instagram_oembed`, {
      params: {
        url: videoUrl,
        access_token: process.env.INSTAGRAM_ACCESS_TOKEN,
        fields: "media_id,author_name,thumbnail_url",
      },
    });

    const mediaId = oembedRes.data.media_id;

    // Fetch full media insights
    const mediaRes = await axios.get(`https://graph.facebook.com/v18.0/${mediaId}`, {
      params: {
        fields: "like_count,comments_count,timestamp,media_type,play_count",
        access_token: process.env.INSTAGRAM_ACCESS_TOKEN,
      },
    });

    const media = mediaRes.data;
    const videoAgeHours = (Date.now() - new Date(media.timestamp).getTime()) / 3600000;

    return {
      platform: "instagram",
      mediaId,
      currentViews: media.play_count || 0,
      likes: media.like_count || 0,
      comments: media.comments_count || 0,
      videoAgeHours: parseFloat(videoAgeHours.toFixed(2)),
      followers: null, // Fetched separately via user profile
    };
  } catch (err) {
    console.error("Instagram API error:", err.message);
    throw new Error("Failed to fetch Instagram data");
  }
}

// ── ROUTES ────────────────────────────────────────────────────────────────────

// Health check
app.get("/", (req, res) => res.json({ status: "Alondria API running" }));

// ── 1. ANALYZE LINK ──
// POST /api/analyze
// Body: { url, userId }
// Returns: platform data + calculated odds preview
app.post("/api/analyze", async (req, res) => {
  const { url, userId } = req.body;
  if (!url) return res.status(400).json({ error: "URL required" });

  try {
    let data;
    if (url.includes("tiktok.com")) {
      data = await getTikTokVideoData(url);
    } else if (url.includes("instagram.com")) {
      data = await getInstagramVideoData(url);
    } else {
      return res.status(400).json({ error: "Only TikTok and Instagram URLs supported" });
    }

    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 2. GET ODDS ──
// POST /api/odds
// Body: { platform, followers, currentViews, targetViews, hours, videoAgeHours }
app.post("/api/odds", (req, res) => {
  const { platform, followers, currentViews, targetViews, hours, videoAgeHours } = req.body;
  if (!platform || !currentViews || !targetViews || !hours) {
    return res.status(400).json({ error: "Missing required fields" });
  }
  const odds = calculateOdds(platform, followers || 10000, currentViews, targetViews, hours, videoAgeHours || 1);
  res.json({ success: true, odds });
});

// ── 3. PLACE BET ──
// POST /api/bets/place
// Body: { userId, url, platform, followers, currentViews, targetViews, hours, videoAgeHours, amount }
app.post("/api/bets/place", async (req, res) => {
  const { userId, url, platform, followers, currentViews, targetViews, hours, videoAgeHours, amount } = req.body;
  if (!userId || !amount || !targetViews) return res.status(400).json({ error: "Missing fields" });

  const user = getOrCreateUser(userId);
  if (user.balance < amount) return res.status(400).json({ error: "Insufficient balance" });

  const odds = calculateOdds(platform, followers || 10000, currentViews, targetViews, hours, videoAgeHours || 1);
  const tier = getLoyaltyTier(user.totalSpent);
  const fee = parseFloat((amount * 0.10).toFixed(2));
  const net = amount - fee;
  const potentialWin = parseFloat((net * odds.multiplier * 0.9).toFixed(2));
  const lossBack = parseFloat((amount * (tier.lossBack / 100)).toFixed(2));
  const expiresAt = new Date(Date.now() + hours * 3600000);

  const bet = {
    betId: uuidv4(),
    userId,
    url,
    platform,
    followers: followers || 0,
    currentViews,
    targetViews,
    hours,
    videoAgeHours: videoAgeHours || 1,
    amount,
    fee,
    net,
    potentialWin,
    lossBack,
    odds,
    tier: tier.name,
    status: "active",
    placedAt: new Date(),
    expiresAt,
    snapshotViews: currentViews,
  };

  // Deduct from balance
  user.balance = parseFloat((user.balance - amount).toFixed(2));
  user.totalSpent = parseFloat((user.totalSpent + amount).toFixed(2));
  user.bets.push(bet.betId);
  db.bets[bet.betId] = bet;

  res.json({ success: true, bet });
});

// ── 4. GET USER BETS ──
// GET /api/bets/:userId
app.get("/api/bets/:userId", (req, res) => {
  const user = getOrCreateUser(req.params.userId);
  const bets = user.bets.map(id => db.bets[id]).filter(Boolean);
  res.json({ success: true, bets, balance: user.balance, totalSpent: user.totalSpent });
});

// ── 5. GET USER PROFILE ──
// GET /api/user/:userId
app.get("/api/user/:userId", (req, res) => {
  const user = getOrCreateUser(req.params.userId);
  const tier = getLoyaltyTier(user.totalSpent);
  const nextTier = LOYALTY_TIERS[LOYALTY_TIERS.indexOf(tier) + 1] || null;
  res.json({ success: true, user: { ...user, tier, nextTier } });
});

// ── 6. STRIPE — CREATE PAYMENT INTENT (deposit) ──
// POST /api/payments/deposit
// Body: { userId, amount } (amount in cents)
app.post("/api/payments/deposit", async (req, res) => {
  const { userId, amount } = req.body;
  if (!userId || !amount) return res.status(400).json({ error: "Missing fields" });

  try {
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(amount * 100), // convert to cents
      currency: "usd",
      automatic_payment_methods: { enabled: true }, // enables Apple Pay, Google Pay, cards
      metadata: { userId, type: "deposit" },
    });

    res.json({ success: true, clientSecret: paymentIntent.client_secret });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 7. STRIPE — WEBHOOK (confirms payment & credits balance) ──
// POST /api/payments/webhook
// Set this URL in your Stripe dashboard under Webhooks
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), (req, res) => {
  const sig = req.headers["stripe-signature"];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    return res.status(400).json({ error: `Webhook error: ${err.message}` });
  }

  if (event.type === "payment_intent.succeeded") {
    const { userId, type } = event.data.object.metadata;
    const amountDollars = event.data.object.amount / 100;

    if (type === "deposit") {
      const user = getOrCreateUser(userId);
      user.balance = parseFloat((user.balance + amountDollars).toFixed(2));
      console.log(`Credited $${amountDollars} to user ${userId}`);
    }
  }

  res.json({ received: true });
});

// ── 8. STRIPE — PAYOUT (withdraw winnings) ──
// POST /api/payments/payout
// Body: { userId, amount, stripeAccountId }
app.post("/api/payments/payout", async (req, res) => {
  const { userId, amount } = req.body;
  const user = getOrCreateUser(userId);

  if (user.balance < amount) return res.status(400).json({ error: "Insufficient balance" });

  try {
    // In production: use Stripe Connect to pay out to user's bank/card
    // For now: deduct from balance and log
    user.balance = parseFloat((user.balance - amount).toFixed(2));
    console.log(`Payout of $${amount} requested by user ${userId}`);
    res.json({ success: true, message: "Payout processed", newBalance: user.balance });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 9. LEADERBOARD ──
// GET /api/leaderboard
app.get("/api/leaderboard", (req, res) => {
  const leaderboard = Object.values(db.users)
    .map(user => {
      const wonBets = user.bets.map(id => db.bets[id]).filter(b => b && b.status === "won");
      const totalEarned = wonBets.reduce((sum, b) => sum + b.potentialWin, 0);
      return { userId: user.userId, wins: wonBets.length, earned: parseFloat(totalEarned.toFixed(2)), totalSpent: user.totalSpent };
    })
    .sort((a, b) => b.earned - a.earned)
    .slice(0, 20);

  res.json({ success: true, leaderboard });
});

// ── AUTO-SETTLE BETS (runs every 5 minutes) ───────────────────────────────────
// This checks expired bets and settles them by re-fetching the current view count
cron.schedule("*/5 * * * *", async () => {
  const now = new Date();
  const expiredBets = Object.values(db.bets).filter(b => b.status === "active" && new Date(b.expiresAt) <= now);

  for (const bet of expiredBets) {
    try {
      let finalViews = bet.snapshotViews;

      // Re-fetch current views from platform
      try {
        let freshData;
        if (bet.platform === "tiktok") freshData = await getTikTokVideoData(bet.url);
        else freshData = await getInstagramVideoData(bet.url);
        finalViews = freshData.currentViews;
      } catch (fetchErr) {
        console.error(`Failed to fetch final views for bet ${bet.betId}:`, fetchErr.message);
      }

      const won = finalViews >= bet.targetViews;
      const user = db.users[bet.userId];

      if (won) {
        // Win: pay out minus house cut
        user.balance = parseFloat((user.balance + bet.potentialWin).toFixed(2));
        bet.status = "won";
        bet.finalViews = finalViews;
        console.log(`Bet ${bet.betId} WON — paid out $${bet.potentialWin} to user ${bet.userId}`);
      } else {
        // Loss: return loss-back percentage
        user.balance = parseFloat((user.balance + bet.lossBack).toFixed(2));
        bet.status = "lost";
        bet.finalViews = finalViews;
        console.log(`Bet ${bet.betId} LOST — returned $${bet.lossBack} to user ${bet.userId}`);
      }
    } catch (err) {
      console.error(`Error settling bet ${bet.betId}:`, err.message);
    }
  }
});

// ── START ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`Alondria backend running on port ${PORT}`));
