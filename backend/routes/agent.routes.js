const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middleware/auth.middleware');
const { rateLimitMiddleware } = require('../lib/rateLimit');
const controller = require('../controllers/agent.controller');

router.use(verifyToken);
router.post('/chat', rateLimitMiddleware({ capacity: 10, perMinute: 10 }, (req) => req.user.id), controller.chat);
router.delete('/conversations', controller.deleteConversations);

module.exports = router;
