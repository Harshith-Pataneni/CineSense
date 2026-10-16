const Interaction = require('../models/Interaction');
const { makeKey, validateInteraction, toHistoryItem } = require('../lib/interactions');

const HISTORY_LIMIT = 500;

exports.addInteraction = async (req, res) => {
  const { value, error } = validateInteraction(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const doc = await Interaction.create({ userId: req.user.id, ...value });
    return res.status(201).json(toHistoryItem(doc));
  } catch (err) {
    console.error('Error adding interaction:', err);
    return res.status(500).json({ error: 'Failed to save interaction' });
  }
};

exports.getMyInteractions = async (req, res) => {
  try {
    const docs = await Interaction.find({ userId: req.user.id })
      .sort({ ts: -1 })
      .limit(HISTORY_LIMIT)
      .lean();
    return res.json({ history: docs.map(toHistoryItem) });
  } catch (err) {
    console.error('Error fetching interactions:', err);
    return res.status(500).json({ error: 'Failed to fetch interactions' });
  }
};

// Called by the existing watched/interested/rating handlers so the event log
// fills up without frontend changes. Never fails the original request.
exports.logInteraction = async (userId, mediaType, mediaId, event, rating) => {
  const key = makeKey(mediaType, mediaId);
  if (!key) return;
  try {
    const doc = { userId, key, event };
    if (rating !== undefined) doc.rating = rating;
    await Interaction.create(doc);
  } catch (err) {
    console.error('Error logging interaction:', err.message);
  }
};
