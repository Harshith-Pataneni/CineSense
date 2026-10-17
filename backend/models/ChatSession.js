const mongoose = require('mongoose');

const RETENTION_DAYS = Number(process.env.CHAT_RETENTION_DAYS || 30);

// One chat session per browser tab session. Messages keep tool results truncated
// to what later turns need; `summary` holds a compressed view of older turns.
const messageSchema = new mongoose.Schema({
  role: { type: String, enum: ['user', 'assistant', 'tool'], required: true },
  text: String,
  toolCalls: [{ _id: false, id: String, name: String, args: mongoose.Schema.Types.Mixed }],
  toolCallId: String,
  name: String,
  result: mongoose.Schema.Types.Mixed,
  turn: Number,
  ts: { type: Date, default: Date.now },
}, { _id: false });

const chatSessionSchema = new mongoose.Schema({
  sessionId: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  messages: [messageSchema],
  summary: { type: String, default: '' },
  excludedKeys: [String],
  surfacedKeys: [String],
  turns: { type: Number, default: 0 },
  promptVersion: String,
  updatedAt: { type: Date, default: Date.now },
});

// Retention: sessions expire RETENTION_DAYS after their last update.
chatSessionSchema.index({ updatedAt: 1 }, { expireAfterSeconds: RETENTION_DAYS * 86400 });

module.exports = mongoose.model('ChatSession', chatSessionSchema);
