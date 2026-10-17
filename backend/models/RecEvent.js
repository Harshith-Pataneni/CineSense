const mongoose = require('mongoose');

// Online evaluation log: one row per impression / click / add / dismiss.
// request_id joins impressions to the actions that followed them.
const recEventSchema = new mongoose.Schema({
  request_id: { type: String, required: true, index: true },
  user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  guest: { type: Boolean, default: false },
  model_version: { type: String, required: true },
  variant: { type: String, default: 'hybrid' },
  surface: { type: String, default: 'feed' },  // feed | decider | sort | chat | similar
  event: {
    type: String,
    enum: ['impression', 'open_detail', 'add_interested', 'add_watched', 'dismiss'],
    required: true,
  },
  key: { type: String, required: true, match: /^(movie|tv):\d+$/ },
  position: { type: Number, min: 0 },
  ts: { type: Date, default: Date.now },
});

recEventSchema.index({ model_version: 1, event: 1 });

module.exports = mongoose.model('RecEvent', recEventSchema);
