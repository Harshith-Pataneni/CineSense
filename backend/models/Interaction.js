const mongoose = require('mongoose');
const { EVENTS } = require('../lib/interactions');

// Append-only event log: one document per user action. The recommender reads
// the full sequence (with timestamps) rather than just the current lists.
const interactionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  key: {
    type: String,
    required: true,
    match: /^(movie|tv):\d+$/,
  },
  event: {
    type: String,
    enum: EVENTS,
    required: true,
  },
  rating: {
    type: Number,
    min: 1,
    max: 10,
  },
  ts: {
    type: Date,
    default: Date.now,
  },
});

interactionSchema.index({ userId: 1, ts: -1 });

module.exports = mongoose.model('Interaction', interactionSchema);
