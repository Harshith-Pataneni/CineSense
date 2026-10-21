require('dotenv').config();

const http = require('http');
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const passport = require('./config/passport');
const authRoutes = require('./routes/auth.routes');
const tmdbRoutes = require('./routes/tmdb.routes');
const userDataRoutes = require('./routes/userData.routes');
const interactionsRoutes = require('./routes/interactions.routes');
const recommendationsRoutes = require('./routes/recommendations.routes');
const agentRoutes = require('./routes/agent.routes');
const { createWsServer } = require('./ws/server');

const app = express();

const allowedOrigins = process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()) : null;
app.use(cors(allowedOrigins ? { origin: allowedOrigins } : undefined));
app.use(express.json({ limit: '256kb' }));
const session = require('express-session');

app.use(session({
  secret: process.env.JWT_SECRET || 'decider_session_secret',
  resave: false,
  saveUninitialized: false,
}));
app.use(passport.initialize());
app.use(passport.session());   // add this too

app.get('/healthz', (req, res) => res.json({ ok: true, mongo: mongoose.connection.readyState === 1 }));
app.use('/auth', authRoutes);
app.use('/api', tmdbRoutes);
app.use('/api/user', userDataRoutes);
app.use('/api/interactions', interactionsRoutes);
app.use('/api/recommendations', recommendationsRoutes);
app.use('/agent', agentRoutes);

// Serve frontend static files from the project root
const path = require('path');
app.use(express.static(path.join(__dirname, '..')));

// Browsers cannot set headers on a WebSocket, so the JWT arrives in the first frame.
function verifyWsToken(token) {
  try {
    return jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    if (err.name === 'TokenExpiredError') err.expired = true;
    throw err;
  }
}

// One agent turn over the socket: load/persist the chat session around runTurn.
function makeAgentRunner() {
  const { runTurn } = require('./agent/loop');
  const { buildDeps } = require('./agent/runtime');
  const { Session, MongoStore } = require('./agent/session');
  const store = new MongoStore();
  return async ({ userId, sessionId, text, uiState, ui, confirm, emit, signal }) => {
    let s = await store.load(sessionId, userId);
    if (!s) s = new Session({ sessionId, userId });
    const deps = await buildDeps({ userId, ui, confirm, uiState, signal, emit });
    const out = await runTurn(s, text, deps);
    await store.save(s);
    return out;
  };
}

function start() {
  // Atlas needs TLS; the local docker-compose Mongo does not (MONGO_TLS=false).
  const tls = process.env.MONGO_TLS !== 'false';
  mongoose.connect(process.env.MONGO_URI, tls ? { tls: true, tlsAllowInvalidCertificates: true } : {})
  .then(() => console.log('MongoDB connected'))
  .catch(err => console.log(err));

  const server = http.createServer(app);
  createWsServer({ server, verifyToken: verifyWsToken, runAgentTurn: makeAgentRunner(), allowedOrigins });
  const PORT = process.env.PORT || 5000;
  server.listen(PORT, () => console.log(`Server running on port ${PORT} (WebSocket on /ws)`));
  return server;
}

if (require.main === module) start();

module.exports = { app, start, verifyWsToken };
