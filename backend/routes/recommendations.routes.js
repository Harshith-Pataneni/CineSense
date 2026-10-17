const express = require('express');
const router = express.Router();
const { verifyToken, optionalToken } = require('../middleware/auth.middleware');
const { rateLimitMiddleware } = require('../lib/rateLimit');
const controller = require('../controllers/recommendations.controller');

const guestLimit = rateLimitMiddleware({ capacity: 60, perMinute: 60 });
const userLimit = rateLimitMiddleware({ capacity: 60, perMinute: 60 }, (req) => req.user?.id || req.ip);

router.post('/guest', guestLimit, controller.recommendGuest);
router.get('/search', guestLimit, controller.search);
router.get('/similar/:type/:id', guestLimit, controller.similar);
router.get('/title/:type/:id', guestLimit, controller.title);
router.post('/events', optionalToken, guestLimit, controller.logEvents);
router.post('/rank', optionalToken, userLimit, controller.rank);
router.post('/', verifyToken, userLimit, controller.recommend);

module.exports = router;
