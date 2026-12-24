require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const http = require('http');
const { sequelize } = require('./db');
const routes = require('./routes');
const { errorHandler, notFound } = require('./middlewares/errorHandler');
const { initSocket } = require('./socket');
const notificationScheduler = require('./services/notificationScheduler');
const requestContext = require('./middlewares/requestContext');

const app = express();
// Behind nginx/Vercel: trust the proxy so req.ip is the real client IP
// (also makes rate-limiting key on the true IP).
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;
const server = http.createServer(app);

/**
 * Middleware Configuration
 */

// Don't advertise the framework — free information for anyone fingerprinting.
app.disable('x-powered-by');

// Security headers. CSP and COEP are off on purpose: this process serves JSON to
// other origins, not documents, so a policy here protects nothing while breaking
// the one HTML page we do return (the email unsubscribe confirmation). HSTS is
// left to the TLS terminator (Caddy), which is the only layer that knows whether
// the request actually arrived over TLS.
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  hsts: false,
}));

// gzip/brotli. Production sits behind Caddy which already compresses, but local
// dev and any deploy without that terminator were serving list endpoints raw —
// and mobile clients feel that on every screen.
app.use(compression());

// CORS configuration
const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:3000')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

function isOriginAllowed(origin) {
  return allowedOrigins.some((allowed) => {
    if (allowed.includes('*')) {
      // Convert wildcard pattern to regex, e.g. https://*.vercel.app
      const escaped = allowed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]+');
      return new RegExp('^' + escaped + '$', 'i').test(origin);
    }
    return allowed === origin;
  });
}

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (e.g. server-to-server, curl)
    if (!origin || isOriginAllowed(origin)) {
      return callback(null, true);
    }
    console.warn(`[CORS] Blocked origin: "${origin}" | Allowed patterns: ${JSON.stringify(allowedOrigins)}`);
    callback(new Error('Not allowed by CORS'));
  },
  credentials: true
}));

// Body parser middleware. Stash the raw body only on provider webhooks so
// Resend/Svix can verify HMAC signatures without doubling heap buffers for every
// JSON request across the API.
app.use(express.json({
  limit: '10mb',
  verify: (req, _res, buf) => {
    if ((req.originalUrl || req.url || '').startsWith('/webhooks')) {
      req.rawBody = buf;
    }
  }
}));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
// A public API caller who sends broken JSON gets the v1 error envelope.
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed' && req.path.startsWith('/api/v1')) {
    return require('./publicApi/v1').sendError(req, res, 400, 'invalid_json', 'The request body is not valid JSON.');
  }
  return next(err);
});

// Seed per-request audit context (IP + user-agent) for downstream audit writes.
app.use(requestContext);

// Resolve the active organization from the workspace header/hostname before
// authentication. Authentication then proves the user belongs to it.
app.use(require('./middlewares/organizationContext'));

// Which portal the caller has open (mentee / mentor / admin) + the mentor clan
// selector. Parse-only; it narrows what a multi-role user is shown and grants
// nothing. See middlewares/portalScope.js.
app.use(require('./middlewares/portalScope'));

// Record every state-changing request (who/what/when/result) to audit_logs.
app.use(require('./middlewares/auditTrail'));

// Request logging in development
if (process.env.NODE_ENV === 'development') {
  app.use((req, res, next) => {
    console.log(`${req.method} ${req.path}`);
    next();
  });
}

/**
 * Routes
 */

// Root endpoint
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Pathment API Server',
    version: '1.0.0',
    environment: process.env.NODE_ENV || 'development'
  });
});

// API routes. The global limiter is a backstop against runaway clients and
// crawlers; the real per-action limits live on the auth and public-intake routes.
// It is a PAIR of limiters (reads and writes have separate budgets) — Express
// flattens the array, and each one skips the other's methods.
// Public API v1 (API keys, its own per-key limit and error envelope) — before
// the app's /api backstop, which is per IP and shaped for the web client.
const { apiLimiter, publicApiIpLimiter, webhookIpLimiter } = require('./middlewares/rateLimiter');
app.use('/api/v1', publicApiIpLimiter, require('./publicApi/v1'));
app.use('/api', ...apiLimiter, routes);

// Provider webhooks (Resend delivery/bounce/complaint) — public, provider-signed.
app.use('/webhooks', webhookIpLimiter, require('./routes/webhooks'));

// 404 handler - must be after all routes
app.use(notFound);

// Global error handler - must be last
app.use(errorHandler);

/**
 * Server Startup
 */
async function start() {
  try {
    // Test database connection
    await sequelize.authenticate();
    console.log('✓ Database connection established successfully');

    // Sync models (use migrations in production)
    // Commented out for now - use migrations instead
    // if (process.env.NODE_ENV === 'development') {
    //   await sequelize.sync({ alter: false });
    //   console.log('✓ Database models synchronized');
    // }

    // Start the DB-backed email queue worker (retries, DLQ, suppression).
    // Replaces the Redis/Bull invite worker — all mail now flows through one
    // Postgres-backed queue, keeping us inside the Upstash command budget.
    if (process.env.EMAIL_WORKER_DISABLED !== 'true') {
      require('./workers/emailWorker').start();
    }

    if (process.env.DATA_RETENTION_ENABLED === 'true') {
      require('./workers/dataRetentionWorker').start();
    }

    // Start HTTP + Socket.IO server
    initSocket(server);
    
    // Initialize RAG subsystem (Workers & Event Listeners)
    const { initializeRag } = require('./features/rag');
    if (process.env.RAG_WORKERS_DISABLED !== 'true') initializeRag();

    // Initialize Certificate Queue Workers (PDF & AI Evaluation)
    if (process.env.CERTIFICATE_WORKER_DISABLED !== 'true') {
      require('./workers/certificateWorker').start();
    }

    if (process.env.NOTIFICATION_SCHEDULER_DISABLED !== 'true') {
      notificationScheduler.start();
      // Group discussion meetings remind 10 minutes out, which an hourly
      // scheduler cannot do, so they run on their own one-minute loop.
      require('./workers/discussionMeetingWorker').start();
    }

    // Pull progress for open course enrollments (Buildment) every 15 minutes.
    if (process.env.COURSE_SYNC_DISABLED !== 'true') {
      require('./workers/courseSyncWorker').start();
    }

    // Process people synced in through the public API (sync_runs).
    if (process.env.SYNC_WORKER_DISABLED !== 'true') {
      require('./workers/syncWorker').start();
    }

    // Send outgoing webhooks (webhook_deliveries), with retries.
    if (process.env.WEBHOOK_WORKER_DISABLED !== 'true') {
      require('./workers/webhookWorker').start();
    }

    server.listen(PORT, () => {
      console.log(`✓ Server running on port ${PORT}`);
      console.log(`✓ Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`✓ API available at: http://localhost:${PORT}/api`);
      console.log(`✓ Health check: http://localhost:${PORT}/api/health`);
      console.log(`✓ Socket.IO path: http://localhost:${PORT}/socket.io`);
    });
  } catch (err) {
    console.error('✗ Failed to start server:', err);
    process.exit(1);
  }
}

// Handle unhandled promise rejections
process.on('unhandledRejection', (err) => {
  console.error('UNHANDLED REJECTION! 💥 Shutting down...');
  console.error(err);
  process.exit(1);
});

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  console.error('UNCAUGHT EXCEPTION! 💥 Shutting down...');
  console.error(err);
  process.exit(1);
});

if (require.main === module) {
  start();
}

module.exports = app;
