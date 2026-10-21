const express = require('express');
const passport = require('../config/passport');
const { register, login } = require('../controllers/auth.controller');
const { verifyToken } = require('../middleware/auth.middleware');

const router = express.Router();

router.post('/register', register);
router.post('/login', login);

router.get('/google', passport.authenticate('google', { scope: ['profile', 'email'] }));

router.get('/google/callback', passport.authenticate('google', { failureRedirect: '/login' }), (req, res) => {
  const frontendBase = process.env.FRONTEND_URL || '';
  res.redirect(`${frontendBase}/Main/index.html?token=${req.user.token}`);
});

module.exports = router;