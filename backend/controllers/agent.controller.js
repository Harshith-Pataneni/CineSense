const { runTurn } = require('../agent/loop');
const { buildDeps, makeCollectingUI } = require('../agent/runtime');
const { Session, MongoStore } = require('../agent/session');

const store = new MongoStore();

exports.chat = async (req, res) => {
  const message = String((req.body || {}).message || '').trim();
  if (!message) return res.status(400).json({ error: 'message is required' });
  if (message.length > 1000) return res.status(400).json({ error: 'message too long' });
  try {
    const sessionId = req.body.session_id;
    let session = sessionId ? await store.load(sessionId, req.user.id) : null;
    if (!session) session = new Session({ userId: req.user.id });
    const ui = makeCollectingUI();
    const deps = await buildDeps({ userId: req.user.id, ui, uiState: req.body.ui_state });
    const out = await runTurn(session, message, deps);
    await store.save(session);
    return res.json({ session_id: session.sessionId, text: out.text, ui_actions: ui.actions, fallback: out.fallback, trace: out.trace });
  } catch (err) {
    console.error('agent chat error:', err);
    return res.status(500).json({ error: 'agent failed' });
  }
};

exports.deleteConversations = async (req, res) => {
  try {
    await store.deleteUser(req.user.id);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: 'failed to delete conversations' });
  }
};
