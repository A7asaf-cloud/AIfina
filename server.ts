import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { configuredAiModel, serverAiKey, integrationAuth, integrationStatus } from './server/integrationConfig';
import cookieParser from 'cookie-parser';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import fs from 'fs';
import { authRouter } from './server/authRouter';
import {
  googleAuthRouter,
  isGoogleAuthConfigured,
  loadGoogleAuthConfig,
  PostgresSessionStore,
} from './server/google-oauth-module';
import { scraperProxy } from './server/scraperProxy';
import { decodeAccessToken } from './server/authUtils';
import { searchFunds, getAllFunds, getFundById } from './server/fundsApi';
import { closeDatabase, initializeDatabase } from './server/database';
import { deleteUserAccount, loadUserData, RevisionConflictError, saveUserData } from './server/userDataStore';
import { DEMO_EMAIL, findAuthUserById } from './server/authFileStore';
import { createFeezbackConsentLink, feezbackIsConfigured } from './server/feezback';

dotenv.config();
let googleSessionStore: PostgresSessionStore | null = null;

function validateProductionEnvironment(): void {
  if (process.env.NODE_ENV !== 'production') return;
  const required = ['DATABASE_URL', 'JWT_SECRET', 'SESSION_SECRET', 'APP_ORIGINS'];
  const missing = required.filter(name => !process.env[name] || process.env[name]?.startsWith('replace-with-'));
  if (missing.length) throw new Error(`Missing required production environment variables: ${missing.join(', ')}`);
  if (process.env.COOKIE_SECURE !== 'true') throw new Error('COOKIE_SECURE must be true in production');
}

// File Database Setup for multi-device sync
const DATA_DIR = path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const USERS_FILE = path.join(DATA_DIR, 'users.json');

function readUsersOnServer(): any[] {
  if (!fs.existsSync(USERS_FILE)) {
    // Seed default demo user on server
    const demoProfile = {
      name: 'ישראל ישראלי',
      netSalary: 16500,
      grossSalary: 22000,
      salaryDay: 10,
      creditDay: 1,
      bankBalance: 24500,
      creditDebt: 4200,
      rent: 4800,
      rentDay: 1,
      hasKeren: true,
      kerenEmp: 2.5,
      kerenEr: 7.5,
      hasPension: true,
      pensionEmp: 6.0,
      pensionEr: 14.83,
      createdAt: new Date().toISOString(),
    };
    
    // Hash of '123456' using simple string hashing
    const hashString = (str: string): string => {
      let hash = 0;
      for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = (hash << 5) - hash + char;
        hash |= 0;
      }
      return hash.toString();
    };

    const demoAccount = {
      id: 'demo_user_id',
      username: 'demo',
      passwordHash: hashString('123456'),
      displayName: 'ישראל ישראלי',
      email: 'demo@finance.il',
      createdAt: new Date().toISOString(),
      profile: demoProfile,
    };
    
    // Default budget plan
    const defaultBudgetPlan = [
      { key: 'דיור', pct: 30, color: '#64748B', emoji: '🏠' },
      { key: 'מזון ושוק', pct: 15, color: '#22C55E', emoji: '🛒' },
      { key: 'תחבורה', pct: 10, color: '#3B82F6', emoji: '🚌' },
      { key: 'חשבונות', pct: 8, color: '#EAB308', emoji: '💡' },
      { key: 'בריאות', pct: 5, color: '#14B8A6', emoji: '🏥' },
      { key: 'בידור', pct: 7, color: '#EC4899', emoji: '🎬' },
      { key: 'חיסכון', pct: 15, color: '#F59E0B', emoji: '💰' },
      { key: 'שונות', pct: 10, color: '#9CA3AF', emoji: '📦' },
    ];

    const demoData = {
      profile: demoProfile,
      transactions: [
        { id: 101, description: 'משכורת חודשית', amount: 16500, date: '2026-07-10', cat: 'הכנסה', color: '#10B981', emoji: '💰', account: 'בנק הפועלים', auto: true },
        { id: 102, description: 'שכר דירה - יולי', amount: -4800, date: '2026-07-01', cat: 'דיור', color: '#64748B', emoji: '🏠', account: 'הוראת קבע' },
        { id: 103, description: 'שופרסל דיל רעננה', amount: -680, date: '2026-07-24', cat: 'סופרמרקט', color: '#22C55E', emoji: '🛒', account: 'Max' },
        { id: 104, description: 'וולט - ג\'ירף סושי', amount: -185, date: '2026-07-26', cat: 'מסעדות וקפה', color: '#F97316', emoji: '🍽️', account: 'Max' },
        { id: 105, description: 'חברת החשמל', amount: -340, date: '2026-07-15', cat: 'חשבונות בית', color: '#EAB308', emoji: '💡', account: 'בנק הפועלים' },
        { id: 106, description: 'פז - דלק מתחם שפיים', amount: -290, date: '2026-07-20', cat: 'דלק ורכב', color: '#84CC16', emoji: '⛽', account: 'Max' },
        { id: 107, description: 'סופר-פארם קניון רננים', amount: -145, date: '2026-07-22', cat: 'בריאות', color: '#14B8A6', emoji: '🏥', account: 'Max' },
        { id: 108, description: 'פרטנר תקשורת', amount: -120, date: '2026-07-05', cat: 'תקשורת', color: '#06B6D4', emoji: '📱', account: 'הוראת קבע' },
        { id: 109, description: 'נטפליקס חודשי', amount: -65, date: '2026-07-03', cat: 'בידור', color: '#EC4899', emoji: '🎬', account: 'Max' },
        { id: 110, description: 'זארה קניון עזריאלי', amount: -390, date: '2026-07-18', cat: 'קניות', color: '#F59E0B', emoji: '🛍️', account: 'Max' },
      ],
      budgetPlan: defaultBudgetPlan,
      investments: {
        kerenValue: 84500,
        kerenYTD: 6.8,
        pensionValue: 240000,
        pensionYTD: 8.2,
        savings: [
          { id: 1, name: 'פק"מ חודשי מתחדש', bank: 'בנק הפועלים', value: 35000, rate: 4.2 },
        ],
        moneyMarket: [
          { id: 101, name: 'מגדל שקלים כספית', value: 50000, yield: 4.6 },
        ],
        portfolioHoldings: [
          { id: 201, symbol: 'NVDA', name: 'NVIDIA Corporation', shares: 25, avgCost: 110, color: '#22C55E' },
          { id: 202, symbol: 'AAPL', name: 'Apple Inc.', shares: 15, avgCost: 195, color: '#3B82F6' },
          { id: 203, symbol: 'TEVA.TA', name: 'Teva Pharmaceutical', shares: 300, avgCost: 14.5, color: '#8B5CF6' },
        ],
        portfolioCash: 2500,
        portfolioHistory: [
          { id: 1, type: 'deposit', amount: 5000, date: '2026-01-15' },
          { id: 2, type: 'buy', symbol: 'NVDA', shares: 25, price: 110, cost: 2750, date: '2026-02-10' },
        ],
      },
      snapshots: {
        kerenValue: [
          { date: '2026-01-01', value: 78000 },
          { date: '2026-04-01', value: 81200 },
          { date: '2026-07-01', value: 84500 },
        ],
        pensionValue: [
          { date: '2026-01-01', value: 220000 },
          { date: '2026-04-01', value: 231000 },
          { date: '2026-07-01', value: 240000 },
        ],
      },
    };
    
    fs.writeFileSync(USERS_FILE, JSON.stringify([demoAccount], null, 2), 'utf8');
    fs.writeFileSync(path.join(DATA_DIR, 'user_data_demo_user_id.json'), JSON.stringify(demoData, null, 2), 'utf8');
    return [demoAccount];
  }
  try {
    return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
  } catch (e) {
    return [];
  }
}

function writeUsersOnServer(users: any[]) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), 'utf8');
}

function readUserDataOnServer(userId: string) {
  const filePath = path.join(DATA_DIR, `user_data_${userId}.json`);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeUserDataOnServer(userId: string, data: any) {
  const filePath = path.join(DATA_DIR, `user_data_${userId}.json`);
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

async function startServer() {
  validateProductionEnvironment();
  await initializeDatabase();
  const app = express();
  const PORT = Number(process.env.PORT || 3000);
  const allowedOrigins = (process.env.APP_ORIGINS || 'http://localhost:3000').split(',').map(value => value.trim()).filter(Boolean);

  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: process.env.NODE_ENV === 'production' ? undefined : false }));
  app.use(cors({ origin(origin, callback) { if (!origin || allowedOrigins.includes(origin)) return callback(null, true); return callback(new Error('Origin not allowed')); }, credentials: true }));
  app.use(rateLimit({ windowMs: 15 * 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use(express.json({ limit: '20mb' }));
  app.use(cookieParser());

  // ── Auth routes ──────────────────────────────────────────────────────────────
  // Google OAuth is intentionally cookie/session based. It is registered first so
  // the legacy email/demo auth routes remain available without handling Google.
  if (isGoogleAuthConfigured()) {
    googleSessionStore = new PostgresSessionStore();
    app.use('/auth', googleAuthRouter(loadGoogleAuthConfig(), googleSessionStore));
  }
  app.get('/auth/google/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ configured: isGoogleAuthConfigured() });
  });
  app.use('/auth', authRouter);
  app.get('/api/integrations/status', integrationAuth, integrationStatus);

  // ── Finance-scraper proxy (forwards /api/scraper/* → localhost:3001/api/*) ──
  // The legacy SQLite scraper is an optional, separately deployed integration.
  // It is deliberately disabled by default so it cannot affect core persistence.
  if (process.env.ENABLE_FINANCE_SCRAPER === 'true') app.use('/api/scraper', scraperProxy);

  // ── JWT middleware (enabled when JWT_SECRET is set) ───────────────────────────
  app.use(async (req, res, next) => {
    const googleCookie = process.env.COOKIE_SECURE === 'true' ? '__Host-app_session' : 'app_session';
    const googleSession = await googleSessionStore?.getSession(req.cookies?.[googleCookie] || '');
    if (googleSession) {
      (req as any).userId = googleSession.googleSubject;
      (req as any).userEmail = googleSession.email;
      return next();
    }
    const secret = process.env.JWT_SECRET;
    if (!secret) return next();                              // auth disabled
    if (!req.path.startsWith('/api/')) return next();       // only guard /api/*
    const pub = ['/api/health', '/api/forex', '/api/market-summary', '/api/stock-quote', '/api/funds'];
    if (pub.some(p => req.path.startsWith(p))) return next(); // public endpoints
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) return res.status(401).json({ detail: 'לא מאומת' });
    try {
      const payload = decodeAccessToken(auth.slice(7));
      if (!await findAuthUserById(payload.sub)) return res.status(401).json({ detail: 'משתמש לא נמצא' });
      (req as any).userId    = payload.sub;
      (req as any).userEmail = payload.email;
      next();
    } catch {
      return res.status(401).json({ detail: 'Token לא תקין או שפג תוקפו' });
    }
  });

  // AI endpoints accept either the normal access token or the Google session
  // already resolved by the middleware above.  Do not use integrationAuth here:
  // it only understands JWTs and would reject a valid Google cookie session.
  const requireAppAuth = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if ((req as any).userId) return next();
    return res.status(401).json({ detail: 'לא מאומת' });
  };

  // Routes that spend the server's Gemini key. The demo account is open to anyone, so it does not count as signed in here.
  const requireAiAccess = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if ((req as any).userEmail === DEMO_EMAIL) {
      const message = 'תכונות ה־AI אינן זמינות בחשבון ההדגמה. התחברו עם חשבון אישי.';
      return res.status(403).json({ detail: message, error: message });
    }
    return requireAppAuth(req, res, next);
  };

  // Generates a Feezback consent link. The browser only receives the resulting
  // one-time link; organisation credentials and the signed JWT stay server-side.
  app.post('/api/open-banking/consent-link', requireAppAuth, async (req, res) => {
    if (!feezbackIsConfigured()) return res.status(503).json({ error: 'Open Banking is awaiting provider onboarding.' });
    try {
      const origin = process.env.APP_URL || process.env.FRONTEND_URL || `${req.protocol}://${req.get('host')}`;
      const link = await createFeezbackConsentLink((req as any).userId, origin.replace(/\/$/, ''));
      res.setHeader('Cache-Control', 'no-store');
      res.json(link);
    } catch (error) {
      // Do not expose provider details, tokens or certificate errors to clients.
      console.error('Open Banking consent-link request failed');
      res.status(502).json({ error: 'Could not start the secure bank connection.' });
    }
  });

  // Health check endpoint
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // ── Gemini-powered statement parser (CSV / Excel content as text) ──────────
  app.post('/api/parse-statement', requireAiAccess, async (req, res) => {
    try {
      const apiKey = getGeminiApiKey(req);
      if (!apiKey) return res.status(400).json({ error: 'מפתח Gemini חסר' });

      const { content } = req.body;
      if (!content || typeof content !== 'string')
        return res.status(400).json({ error: 'תוכן קובץ חסר' });

      const ai = new GoogleGenAI({ apiKey });

      const CAT_META: Record<string, { color: string; emoji: string }> = {
        'הכנסה':    { color: '#10B981', emoji: '💰' },
        'מזון ושוק':{ color: '#22C55E', emoji: '🛒' },
        'דיור':     { color: '#64748B', emoji: '🏠' },
        'תחבורה':  { color: '#3B82F6', emoji: '🚌' },
        'חשבונות': { color: '#EAB308', emoji: '💡' },
        'בריאות':  { color: '#14B8A6', emoji: '🏥' },
        'בידור':   { color: '#EC4899', emoji: '🎬' },
        'קניות':   { color: '#F59E0B', emoji: '🛍️' },
        'חיסכון':  { color: '#8B5CF6', emoji: '💎' },
        'שונות':   { color: '#9CA3AF', emoji: '📦' },
      };
      const VALID_CATS = Object.keys(CAT_META);

      const prompt = `אתה מומחה בניתוח דפי חשבון בנק וכרטיסי אשראי ישראליים.

להלן תוכן קובץ CSV/Excel של דף חשבון:
---
${content.slice(0, 9000)}
---

משימה: חלץ את כל שורות העסקאות בלבד. התעלם מכותרות, סיכומים ומידע כללי.
לכל עסקה החזר:
- date: תאריך בפורמט YYYY-MM-DD (שנה 2 ספרות → הנח 20XX)
- description: שם בית העסק / תיאור הפעולה (לא תאריך, לא מספר)
- amount: הסכום כמספר חיובי
- type: "expense" עבור חיוב/הוצאה, "income" עבור זיכוי/הכנסה
- cat: קטגוריה אחת בלבד מהרשימה: ${VALID_CATS.join(' | ')}

כללים:
- אם יש שתי עמודות תאריך (עסקה + חיוב) — קח את תאריך העסקה
- אם הסכום שלילי בקובץ → type="expense"
- אם הסכום חיובי בעמודת "זכות" → type="income"
- בקובץ אשראי (Max/Cal) כל העסקאות הן expense

החזר אך ורק JSON תקין ללא markdown:
[{"date":"YYYY-MM-DD","description":"שם","amount":number,"type":"expense","cat":"מזון ושוק"}]`;

      const response = await generateGeminiContent(ai, { contents: prompt });
      const raw = (response.text || '').replace(/```json/gi, '').replace(/```/g, '').trim();
      const first = raw.indexOf('[');
      const last  = raw.lastIndexOf(']');
      if (first === -1 || last === -1) throw new Error('Gemini לא החזיר JSON תקין');

      const parsed = JSON.parse(raw.substring(first, last + 1));
      const transactions = (parsed as any[]).map((t: any, i: number) => {
        const cat = VALID_CATS.includes(t.cat) ? t.cat : 'שונות';
        const meta = CAT_META[cat];
        const absAmt = Math.abs(parseFloat(t.amount) || 0);
        return {
          id: Date.now() + i + Math.random(),
          description: String(t.description || '').trim(),
          amount: t.type === 'income' ? absAmt : -absAmt,
          date: String(t.date || '').slice(0, 10),
          cat,
          color: meta.color,
          emoji: meta.emoji,
          account: 'ייבוא',
        };
      }).filter((t: any) => t.description && t.amount !== 0 && t.date);

      return res.json({ transactions });
    } catch (e: any) {
      console.error('parse-statement error:', e);
      return res.status(500).json({ error: e.message });
    }
  });

  // ── AI transaction categorization for CSV imports ──────────────────────────
  app.post('/api/categorize', requireAiAccess, async (req, res) => {
    try {
      const apiKey = getGeminiApiKey(req);
      if (!apiKey) return res.status(400).json({ error: 'מפתח Gemini חסר' });

      const { descriptions } = req.body;
      if (!Array.isArray(descriptions) || descriptions.length === 0)
        return res.status(400).json({ error: 'רשימת תיאורים חסרה' });

      const ai = new GoogleGenAI({ apiKey });
      const prompt = `סווג כל תיאור עסקה לאחת מהקטגוריות הבאות בלבד. אל תמציא קטגוריות חדשות.

קטגוריות: הכנסה | מזון ושוק | דיור | תחבורה | חשבונות | בריאות | בידור | קניות | חיסכון | שונות

תיאורים:
${descriptions.map((d: string, i: number) => `${i + 1}. ${d}`).join('\n')}

החזר JSON בלבד (ללא markdown):
{"results":["קטגוריה לתיאור 1","קטגוריה לתיאור 2",...]}
חייב להיות בדיוק ${descriptions.length} קטגוריות לפי הסדר.`;

      const response = await generateGeminiContent(ai, { contents: prompt });
      const text = response.text || '';
      const clean = text.replace(/```json/gi, '').replace(/```/g, '').trim();
      const first = clean.indexOf('{');
      const last  = clean.lastIndexOf('}');
      const json  = JSON.parse(clean.substring(first, last + 1));
      // Normalize categories to match exactly
      const VALID = ['הכנסה','מזון ושוק','דיור','תחבורה','חשבונות','בריאות','בידור','קניות','חיסכון','שונות'];
      const normalized = (json.results || []).map((c: string) => VALID.includes(c) ? c : 'שונות');
      return res.json({ results: normalized });
    } catch (e: any) {
      console.error('Categorize error:', e);
      return res.status(500).json({ error: e.message });
    }
  });

  // ── Israeli pension/keren fund search ──────────────────────────────────────
  app.get('/api/funds/search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    const type = req.query.type === 'keren' ? 'keren' : 'pension';
    if (!q) return res.json(getAllFunds(type).slice(0, 10));
    try {
      const results = await searchFunds(q, type);
      res.json(results.slice(0, 15));
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get('/api/funds/all', (req, res) => {
    const type = req.query.type === 'keren' ? 'keren' : 'pension';
    res.json(getAllFunds(type));
  });

  app.get('/api/funds/:id', async (req, res) => {
    const fund = await getFundById(req.params.id);
    if (!fund) return res.status(404).json({ error: 'Fund not found' });
    res.json(fund);
  });

  // Live Forex Endpoint (USD/ILS, EUR/ILS)
  app.get('/api/forex', async (req, res) => {
    try {
      const response = await fetch('https://open.er-api.com/v6/latest/USD');
      if (response.ok) {
        const data = await response.json();
        const ils = data.rates?.ILS || 3.72;
        const eur = data.rates?.EUR || 0.92;
        const eurIls = ils / eur;
        return res.json({
          success: true,
          rates: {
            USD_ILS: parseFloat(ils.toFixed(4)),
            EUR_ILS: parseFloat(eurIls.toFixed(4)),
            lastUpdated: new Date().toISOString(),
          },
        });
      }
    } catch (e) {
      console.error('Forex fetch error:', e);
    }
    return res.json({
      success: true,
      rates: {
        USD_ILS: 3.72,
        EUR_ILS: 4.02,
        lastUpdated: new Date().toISOString(),
      },
    });
  });

  // AI credentials are server-only. Client supplied keys are intentionally ignored.
  function getGeminiApiKey(_req?: express.Request): string | undefined { return serverAiKey(); }

  // Multi-model fallback helper for Gemini API calls
  async function generateGeminiContent(ai: GoogleGenAI, params: { contents: any; config?: any }) {
    // AI Studio keys can have access to a different model set than the local
    // preview. Try the configured model first, then stable Flash fallbacks.
    const modelsToTry = [...new Set([
      configuredAiModel(),
      'gemini-2.5-flash',
      'gemini-2.0-flash',
    ])];
    let lastError: any = null;

    for (const modelName of modelsToTry) {
      try {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: params.contents,
          ...(params.config ? { config: params.config } : {}),
        });
        if (response && response.text) {
          return response;
        }
      } catch (e: any) {
        console.warn('Gemini request failed');
        lastError = e;
      }
    }
    throw lastError || new Error('כל דגמי Gemini נכשלו במענה');
  }

  // Test Gemini AI Key Endpoint
  app.post('/api/test-ai', requireAiAccess, async (req, res) => {
    try {
      const apiKey = getGeminiApiKey(req);
      if (!apiKey) {
        return res.status(400).json({
          success: false,
          error: 'מפתח GEMINI_API_KEY חסר. ניתן להגדיר אותו בהגדרות האפליקציה או במשתני השרת.',
        });
      }

      const ai = new GoogleGenAI({ apiKey });
      const response = await generateGeminiContent(ai, {
        contents: 'תגיב בעברית במילה אחת בלבד: "OK"',
      });

      if (response && response.text) {
        return res.json({
          success: true,
          message: 'מפתח ה-Gemini API תקין, פעיל ומגיב בהצלחה! 🤖✨',
        });
      } else {
        return res.status(400).json({
          success: false,
          error: 'תגובה ריקה משרת ה-AI.',
        });
      }
    } catch (e: any) {
      console.error('Test AI request failed');
      return res.status(400).json({
        success: false,
        error: 'AI provider unavailable; check configuration and quota.',
      });
    }
  });

  // Generic Gemini proxy — uses server GEMINI_API_KEY, no client key needed
  app.post('/api/gemini/proxy', requireAiAccess, async (req, res) => {
    try {
      const apiKey = getGeminiApiKey(req);
      if (!apiKey) return res.status(503).json({ error: 'GEMINI_API_KEY לא מוגדר בשרת' });
      const { contents } = req.body;
      if (!contents) return res.status(400).json({ error: 'contents חסר' });
      const ai = new GoogleGenAI({ apiKey });
      const response = await generateGeminiContent(ai, { contents });
      return res.json({ text: response.text || '' });
    } catch (e: any) {
      console.error('Gemini proxy failed:', e?.message || e);
      return res.status(502).json({ error: 'שירות Gemini לא זמין עבור המודל או המפתח שהוגדרו. נסו שוב בעוד רגע.' });
    }
  });

  // Google Finance Quote Scraper Fallback
  async function fetchGoogleQuote(symbol: string) {
    let cleanSymbol = symbol.trim();
    let exchange = '';
    
    if (cleanSymbol.endsWith('.TA')) {
      cleanSymbol = cleanSymbol.replace('.TA', '');
      exchange = 'TLV';
    } else if (cleanSymbol.includes(':')) {
      const parts = cleanSymbol.split(':');
      cleanSymbol = parts[0];
      exchange = parts[1];
    }

    const exchangesToTry = exchange ? [exchange] : ['NASDAQ', 'NYSE', 'TLV'];
    
    for (const ex of exchangesToTry) {
      try {
        const url = `https://www.google.com/finance/quote/${encodeURIComponent(cleanSymbol)}:${ex}?hl=en`;
        const res = await fetch(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept': 'text/html',
          },
        });
        if (!res.ok) continue;
        
        const html = await res.text();
        
        const pdsbrcRegex = /jsname="Pdsbrc"[^>]*>\s*<span>([^<]+)<\/span>/gi;
        let match;
        const prices: { value: string; index: number }[] = [];
        while ((match = pdsbrcRegex.exec(html)) !== null) {
          prices.push({ value: match[1], index: match.index });
        }
        
        const currencyRegex = /(?:[\$\₪\€\£]|[A-Z]{3})[\s\u00A0]*[0-9,]+\.[0-9]+/i;
        const mainPriceObj = prices.find(p => currencyRegex.test(p.value));
        if (!mainPriceObj) continue;

        const mainPriceString = mainPriceObj.value;
        const mainPriceIndex = mainPriceObj.index;
        
        const subHtml = html.substring(mainPriceIndex, mainPriceIndex + 2000);
        const absChangeMatch = subHtml.match(/jsname="xnruHf"[^>]*>\s*<span[^>]*>\s*<span[^>]*>([^<]+)<\/span>/i) ||
                               subHtml.match(/jsname="xnruHf"[^>]*>\s*<span[^>]*>([^<]+)<\/span>/i);
        const pctChangeMatch = subHtml.match(/jsname="vY9t3b"[^>]*>\s*<span[^>]*>\s*<span[^>]*>([^<]+)<\/span>/i) ||
                               subHtml.match(/jsname="vY9t3b"[^>]*>\s*<span[^>]*>([^<]+)<\/span>/i);
                               
        let isNegative = subHtml.includes('arrow_downward') || (pctChangeMatch && pctChangeMatch[1].includes('-'));
        let sign = isNegative ? -1 : 1;
        
        const numMatch = mainPriceString.match(/[0-9,]+\.[0-9]+/);
        const curMatch = mainPriceString.match(/^[^\s\u00A0\d]+/);
        
        if (numMatch) {
          const rawPrice = parseFloat(numMatch[0].replace(/,/g, ''));
          let currency = curMatch ? curMatch[0].trim() : 'USD';
          let price = rawPrice;
          if (currency === 'ILA') {
            price = price / 100;
            currency = 'ILS';
          }
          if (currency === '$') currency = 'USD';
          if (currency === '₪') currency = 'ILS';
          
          const pctChangeText = pctChangeMatch ? pctChangeMatch[1].replace(/[+\-%\s]/g, '').trim() : '0';
          const changePercent = parseFloat(pctChangeText) * sign;
          
          const nameMatch = html.match(/<div class="zzDeGe">([^<]+)<\/div>/i) || html.match(/class="gO24Ff">([^<]+)<\/div>/i);
          const companyName = nameMatch ? nameMatch[1].trim() : cleanSymbol;
          
          return {
            success: true,
            symbol: symbol,
            price: parseFloat(price.toFixed(2)),
            prevClose: parseFloat((price / (1 + changePercent / 100)).toFixed(2)),
            changePercent: parseFloat(changePercent.toFixed(2)),
            currency,
            companyName,
            apiSource: `Google Finance Scraped (${ex})`,
            lastUpdated: new Date().toISOString(),
          };
        }
      } catch (e) {
        console.error(`Google scrape error for ${cleanSymbol} on ${ex}:`, e);
      }
    }
    return null;
  }

  // Live Stock & Crypto Quote Endpoint with multi-tier API fallbacks
  app.get('/api/stock-quote/:symbol', async (req, res) => {
    let rawParam = req.params.symbol || 'AAPL';
    try {
      rawParam = decodeURIComponent(rawParam);
    } catch (e) {}

    let symbol = rawParam.replace(/^\$/, '').trim();

    if (!symbol) {
      return res.json({ success: false, error: 'סימול ריק' });
    }

    const upperSymbol = symbol.toUpperCase();

    // Hebrew & Popular Synonym Mappings
    const HEBREW_MAP: Record<string, string> = {
      'טסלה': 'TSLA',
      'אנבידיה': 'NVDA',
      'אפל': 'AAPL',
      'אמזון': 'AMZN',
      'מיקרוסופט': 'MSFT',
      'גוגל': 'GOOGL',
      'מטה': 'META',
      'פייסבוק': 'META',
      'טבע': 'TEVA',
      'אלביט': 'ESLT',
      'אינטל': 'INTC',
      'דיסני': 'DIS',
      'נטפליקס': 'NFLX',
      'נייקי': 'NKE',
      'פייפאל': 'PYPL',
      'בואינג': 'BA',
      'ביטקוין': 'BTC-USD',
      'אתריום': 'ETH-USD',
      'סולאנה': 'SOL-USD',
      'לאומי': 'LUMI.TA',
      'פועלים': 'POLI.TA',
      'שופרסל': 'SAE.TA',
      'אל על': 'ELAL.TA',
      'אלעל': 'ELAL.TA',
      'נייס': 'NICE',
      'טאואר': 'TSEM',
      'ספיי': 'SPY',
      'אס אנד פי': 'SPY',
      'נאסדק': 'QQQ',
      'TA35': 'TA35.TA',
      'BTC': 'BTC-USD',
      'ETH': 'ETH-USD',
      'SOL': 'SOL-USD',
    };

    const mappedSymbol = HEBREW_MAP[symbol] || HEBREW_MAP[symbol.toLowerCase()] || upperSymbol;

    // Crypto API Layer (CoinGecko)
    const CRYPTO_COINGECKO_MAP: Record<string, string> = {
      'BTC-USD': 'bitcoin',
      'BTC': 'bitcoin',
      'ETH-USD': 'ethereum',
      'ETH': 'ethereum',
      'SOL-USD': 'solana',
      'SOL': 'solana',
      'DOGE-USD': 'dogecoin',
      'DOGE': 'dogecoin',
      'ADA-USD': 'cardano',
      'ADA': 'cardano',
      'XRP-USD': 'ripple',
      'XRP': 'ripple',
    };

    if (CRYPTO_COINGECKO_MAP[mappedSymbol]) {
      const coinId = CRYPTO_COINGECKO_MAP[mappedSymbol];
      try {
        const cgRes = await fetch(
          `https://api.coingecko.com/api/v3/simple/price?ids=${coinId}&vs_currencies=usd&include_24hr_change=true`,
          { headers: { Accept: 'application/json' } }
        );
        if (cgRes.ok) {
          const cgData = await cgRes.json();
          if (cgData[coinId]) {
            const price = cgData[coinId].usd;
            const changePercent = cgData[coinId].usd_24h_change || 0;
            return res.json({
              success: true,
              symbol: mappedSymbol,
              price: parseFloat(price.toFixed(2)),
              prevClose: parseFloat((price / (1 + changePercent / 100)).toFixed(2)),
              changePercent: parseFloat(changePercent.toFixed(2)),
              currency: 'USD',
              companyName: `${coinId.charAt(0).toUpperCase() + coinId.slice(1)} (Crypto API)`,
              apiSource: 'CoinGecko Live',
              lastUpdated: new Date().toISOString(),
            });
          }
        }
      } catch (e) {
        console.warn(`CoinGecko fetch failed for ${coinId}:`, e);
      }
    }

    // Helper to fetch Yahoo Finance Chart
    async function fetchYahooChart(ticker: string) {
      const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
      for (const host of hosts) {
        try {
          const url = `https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=1d`;
          const response = await fetch(url, {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
              'Accept': 'application/json',
            },
          });
          if (response.ok) {
            const data = await response.json();
            const result = data.chart?.result?.[0];
            if (result) {
              const meta = result.meta;
              let currentPrice = meta.regularMarketPrice || meta.chartPreviousClose || 0;
              let prevClose = meta.chartPreviousClose || currentPrice;
              let currency = meta.currency || 'USD';

              if (currency === 'ILA') {
                currentPrice = currentPrice / 100;
                prevClose = prevClose / 100;
                currency = 'ILS';
              }

              const changePercent = prevClose ? ((currentPrice - prevClose) / prevClose) * 100 : 0;
              const companyName = meta.shortName || meta.longName || ticker;

              if (currentPrice > 0) {
                return {
                  success: true,
                  symbol: meta.symbol || ticker,
                  price: parseFloat(currentPrice.toFixed(2)),
                  prevClose: parseFloat(prevClose.toFixed(2)),
                  changePercent: parseFloat(changePercent.toFixed(2)),
                  currency,
                  companyName,
                  apiSource: 'Yahoo Finance Live',
                  lastUpdated: new Date().toISOString(),
                };
              }
            }
          }
        } catch (e) {
          console.error(`Error fetching Yahoo chart for ${ticker}:`, e);
        }
      }
      return null;
    }

    // 1. Primary Chart Fetch
    let quote = await fetchYahooChart(mappedSymbol);
    if (quote) {
      return res.json(quote);
    }

    // 2. Google Finance Scraper Fallback
    quote = await fetchGoogleQuote(mappedSymbol);
    if (quote) {
      return res.json(quote);
    }

    // 3. Search API Fallback
    try {
      const searchUrl = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&quotesCount=1`;
      const searchRes = await fetch(searchUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
      });
      if (searchRes.ok) {
        const searchData = await searchRes.json();
        const foundSymbol = searchData.quotes?.[0]?.symbol;
        if (foundSymbol) {
          quote = await fetchYahooChart(foundSymbol) || await fetchGoogleQuote(foundSymbol);
          if (quote) {
            return res.json(quote);
          }
        }
      }
    } catch (e) {
      console.error(`Yahoo Search error for ${symbol}:`, e);
    }

    // 3. Reliable Static Financial Dictionary Fallback (Guarantees no dead ends)
    const STATIC_FINANCIAL_FALLBACKS: Record<string, { price: number; changePct: number; name: string; currency?: string }> = {
      'AAPL': { price: 340.08, changePct: 0.94, name: 'Apple Inc.' },
      'NVDA': { price: 197.01, changePct: 0.25, name: 'NVIDIA Corporation' },
      'TSLA': { price: 307.44, changePct: -0.58, name: 'Tesla, Inc.' },
      'MSFT': { price: 393.35, changePct: 1.09, name: 'Microsoft Corporation' },
      'AMZN': { price: 230.86, changePct: -0.23, name: 'Amazon.com, Inc.' },
      'GOOGL': { price: 333.71, changePct: 2.19, name: 'Alphabet Inc.' },
      'META': { price: 685.50, changePct: 1.45, name: 'Meta Platforms, Inc.' },
      'SPY': { price: 602.15, changePct: 0.65, name: 'SPDR S&P 500 ETF Trust' },
      'QQQ': { price: 520.40, changePct: 1.12, name: 'Invesco QQQ Trust' },
      'TEVA': { price: 31.67, changePct: 1.90, name: 'Teva Pharmaceutical Industries' },
      'BTC-USD': { price: 64371.02, changePct: 0.81, name: 'Bitcoin USD' },
      'ETH-USD': { price: 3450.20, changePct: 1.35, name: 'Ethereum USD' },
    };

    const fallbackKey = STATIC_FINANCIAL_FALLBACKS[mappedSymbol] ? mappedSymbol : STATIC_FINANCIAL_FALLBACKS[upperSymbol] ? upperSymbol : null;
    if (fallbackKey) {
      const fb = STATIC_FINANCIAL_FALLBACKS[fallbackKey];
      return res.json({
        success: true,
        symbol: fallbackKey,
        price: fb.price,
        prevClose: parseFloat((fb.price / (1 + fb.changePct / 100)).toFixed(2)),
        changePercent: fb.changePct,
        currency: fb.currency || 'USD',
        companyName: fb.name,
        apiSource: 'Global Market Index (Fallback)',
        lastUpdated: new Date().toISOString(),
      });
    }

    return res.json({
      success: false,
      symbol,
      error: `לא ניתן להביא מחיר שוק בלייב עבור ${symbol}`,
    });
  });

  // Live Market Summary Endpoint (S&P 500, Nasdaq, BTC, ETH, USD/ILS)
  app.get('/api/market-summary', async (req, res) => {
    try {
      // Fetch CoinGecko crypto + ER-API for USD/ILS in parallel
      const [cgRes, fxRes] = await Promise.allSettled([
        fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true'),
        fetch('https://open.er-api.com/v6/latest/USD'),
      ]);

      let btcPrice = 64371.02;
      let btcChange = 0.81;
      let ethPrice = 3450.20;
      let ethChange = 1.35;
      let usdIls = 3.65;

      if (cgRes.status === 'fulfilled' && cgRes.value.ok) {
        const cgData = await cgRes.value.json();
        if (cgData.bitcoin) {
          btcPrice = cgData.bitcoin.usd;
          btcChange = cgData.bitcoin.usd_24h_change || 0;
        }
        if (cgData.ethereum) {
          ethPrice = cgData.ethereum.usd;
          ethChange = cgData.ethereum.usd_24h_change || 0;
        }
      }

      if (fxRes.status === 'fulfilled' && fxRes.value.ok) {
        const fxData = await fxRes.value.json();
        if (fxData.rates?.ILS) {
          usdIls = fxData.rates.ILS;
        }
      }

      return res.json({
        success: true,
        indices: [
          { symbol: 'SPY', name: 'S&P 500 (SPY)', price: 602.15, changePercent: 0.65, type: 'stock' },
          { symbol: 'QQQ', name: 'Nasdaq (QQQ)', price: 520.40, changePercent: 1.12, type: 'stock' },
          { symbol: 'BTC', name: 'Bitcoin (BTC)', price: parseFloat(btcPrice.toFixed(2)), changePercent: parseFloat(btcChange.toFixed(2)), type: 'crypto' },
          { symbol: 'ETH', name: 'Ethereum (ETH)', price: parseFloat(ethPrice.toFixed(2)), changePercent: parseFloat(ethChange.toFixed(2)), type: 'crypto' },
          { symbol: 'USD/ILS', name: 'שער דולר', price: parseFloat(usdIls.toFixed(3)), changePercent: 0.15, type: 'forex', currency: 'ILS' },
        ],
        lastUpdated: new Date().toISOString(),
      });
    } catch (e) {
      return res.json({
        success: true,
        indices: [
          { symbol: 'SPY', name: 'S&P 500 (SPY)', price: 602.15, changePercent: 0.65, type: 'stock' },
          { symbol: 'QQQ', name: 'Nasdaq (QQQ)', price: 520.40, changePercent: 1.12, type: 'stock' },
          { symbol: 'BTC', name: 'Bitcoin (BTC)', price: 64371.02, changePercent: 0.81, type: 'crypto' },
          { symbol: 'USD/ILS', name: 'שער דולר', price: 3.65, changePercent: 0.15, type: 'forex', currency: 'ILS' },
        ],
      });
    }
  });

  // Gemini API OCR / Multimodal Vision Endpoint for receipts & bank statements
  app.post('/api/ocr', requireAiAccess, async (req, res) => {
    try {
      const apiKey = getGeminiApiKey(req);
      if (!apiKey) {
        return res.status(400).json({
          error: 'מפתח GEMINI_API_KEY חסר. ניתן להגדיר אותו בהגדרות האפליקציה או במשתני השרת.',
        });
      }

      const { imageBase64, mimeType, docType } = req.body;
      if (!imageBase64) {
        return res.status(400).json({ error: 'חסר קובץ/תמונה לעיבוד (imageBase64)' });
      }

      const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',').pop() : imageBase64;
      const ai = new GoogleGenAI({ apiKey });

      let promptText = `אתה אלגוריתם חכם לזיהוי עסקאות פיננסיות וקבלה. חלץ את כל העסקאות מהתמונה.
החזר אך ורק מערך JSON תקין במבנה הבא ללא טקסט נוסף וללא markdown:
[{"date":"YYYY-MM-DD","description":"שם בית העסק","amount":number}]
חוקים:
- סכום שלילי = הוצאה / חיוב.
- סכום חיובי = הכנסה / זיכוי.
- אם אין שנה, השתמש בשנה הנוכחית (${new Date().getFullYear()}).
- חלץ את כל השורות שגלויות בתמונה.`;

      if (docType === 'stocks') {
        promptText = `חלץ את כל ניירות הערך (מניות/תעודות סל) מתמונת תיק ההשקעות.
החזר אך ורק מערך JSON במבנה הבא:
[{"symbol":"TICKER","name":"שם החברה","shares":number,"avgCost":number,"currentPrice":number}]
- symbol: הסימול הבינלאומי (כגון NVDA, AAPL, TEVA)
- avgCost: מחיר רכישה ממוצע למניה בדולרים
- currentPrice: מחיר נוכחי למניה`;
      } else if (docType === 'keren' || docType === 'pension') {
        promptText = `חלץ את השווי הכולל (בשקלים) והתשואה המתוארת בדוח/צילום המסך.
החזר אך ורק JSON תקין:
{"value":number, "ytd":number}`;
      }

      const response = await generateGeminiContent(ai, {
        contents: [
          {
            role: 'user',
            parts: [
              { text: promptText },
              {
                inlineData: {
                  data: cleanBase64,
                  mimeType: mimeType || 'image/jpeg',
                },
              },
            ],
          },
        ],
      });

      const responseText = response.text || '';
      // Bulletproof JSON parsing logic
      let cleanedText = responseText.replace(/```json/gi, '').replace(/```/g, '').trim();
      const firstBracket = cleanedText.indexOf('[');
      const lastBracket = cleanedText.lastIndexOf(']');
      const firstBrace = cleanedText.indexOf('{');
      const lastBrace = cleanedText.lastIndexOf('}');

      let jsonResult = null;
      try {
        if (firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket) {
          jsonResult = JSON.parse(cleanedText.substring(firstBracket, lastBracket + 1));
        } else if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
          jsonResult = JSON.parse(cleanedText.substring(firstBrace, lastBrace + 1));
        } else {
          jsonResult = JSON.parse(cleanedText);
        }
        return res.json({ success: true, result: jsonResult });
      } catch (e) {
        return res.json({ success: true, rawText: responseText, result: null });
      }
    } catch (error: any) {
      console.error('OCR Error:', error);
      return res.status(500).json({ error: error.message || 'Error processing OCR' });
    }
  });

  // Gemini AI Financial Advisor Endpoint
  app.post('/api/ai-advisor', requireAiAccess, async (req, res) => {
    try {
      const apiKey = getGeminiApiKey(req);
      if (!apiKey) {
        return res.status(400).json({
          error: 'מפתח GEMINI_API_KEY חסר. ניתן להגדיר אותו בהגדרות.',
        });
      }

      const { netSalary, monthExpense, monthIncome, safeToSpend, stockVal, topCategories } = req.body;

      const promptText = `אתה יועץ פיננסי אישי וחכם. נתח את הנתונים הפיננסיים של המשתמש:
- משכורת נטו: ₪${netSalary || 0}
- הכנסות החודש: ₪${monthIncome || 0}
- הוצאות החודש: ₪${monthExpense || 0}
- יתרה פנויה לתקציב: ₪${safeToSpend || 0}
- שווי תיק השקעות: $${stockVal || 0}
- קטגוריות מובילות: ${JSON.stringify(topCategories || [])}

תן 3 תובנות/המלצות פיננסיות קצרות, ממוקדות ומעשיות בעברית.
החזר אך ורק JSON תקין במבנה הבא ללא markdown:
{"insights":["תובנה 1", "תובנה 2", "תובנה 3"]}`;

      const ai = new GoogleGenAI({ apiKey });
      const response = await generateGeminiContent(ai, {
        contents: promptText,
      });

      const responseText = response.text || '';
      let cleanedText = responseText.replace(/```json/gi, '').replace(/```/g, '').trim();
      const firstBrace = cleanedText.indexOf('{');
      const lastBrace = cleanedText.lastIndexOf('}');

      if (firstBrace !== -1 && lastBrace !== -1) {
        const jsonResult = JSON.parse(cleanedText.substring(firstBrace, lastBrace + 1));
        return res.json({ success: true, insights: jsonResult.insights || [] });
      }

      return res.json({ success: true, insights: [responseText] });
    } catch (error: any) {
      console.error('AI Advisor Error:', error);
      return res.status(500).json({ error: error.message || 'שגיאה בניתוח AI' });
    }
  });

  // User Authentication and Sync Endpoints
  app.get('/api/user/load/:userId', async (req, res) => {
    try {
      const userId = req.params.userId;
      const reqUserId = (req as any).userId;
      if (!reqUserId || reqUserId !== userId) return res.status(403).json({ error: 'אין הרשאה' });
      const record = await loadUserData(userId);
      if (!record) {
        return res.status(404).json({ error: 'לא נמצאו נתונים עבור משתמש זה' });
      }
      res.json(record);
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'שגיאה בטעינת נתונים' });
    }
  });

  app.post('/api/user/save', async (req, res) => {
    try {
      const { userId, data, expectedRevision } = req.body;
      if (!userId || !data) {
        return res.status(400).json({ error: 'נתונים חסרים לשמירה' });
      }
      const reqUserId = (req as any).userId;
      if (!reqUserId || reqUserId !== userId) return res.status(403).json({ error: 'אין הרשאה' });
      if (!Number.isInteger(expectedRevision) || expectedRevision < 0) return res.status(400).json({ error: 'נדרשת גרסת נתונים תקינה' });
      const revision = await saveUserData(userId, data, expectedRevision);
      res.json({ success: true, revision });
    } catch (e: any) {
      if (e instanceof RevisionConflictError) return res.status(409).json({ error: 'הנתונים השתנו במכשיר אחר. רעננו ונסו שוב.' });
      res.status(500).json({ error: e.message || 'שגיאה בשמירת נתונים' });
    }
  });
  app.delete('/api/user/account', async (req, res) => {
    const userId = (req as any).userId;
    if (!userId) return res.status(401).json({ error: 'לא מאומת' });
    try { return (await deleteUserAccount(userId)) ? res.sendStatus(204) : res.sendStatus(404); }
    catch { return res.status(500).json({ error: 'מחיקת החשבון נכשלה' }); }
  });
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
  const server = app.listen(PORT, host, () => {
    console.log(`Server running on http://${host}:${PORT}`);
  });
  const shutdown = async () => { server.close(async () => { await closeDatabase(); process.exit(0); }); };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer();
