const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middleware/auth.middleware');
const interactionsController = require('../controllers/interactions.controller');

router.use(verifyToken);

router.post('/', interactionsController.addInteraction);
router.get('/me', interactionsController.getMyInteractions);

module.exports = router;
