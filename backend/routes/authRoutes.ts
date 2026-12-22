import { Router } from 'express';
import {
  getCurrentUser,
  linkWalletToAccount,
  loginAccount,
  registerAccount,
  requestAuthNonce,
  updateProfile,
  verifyWalletSignature,
} from '../controllers/authController.ts';
import { asyncHandler, requireAuth } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';

const router = Router();

const authLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 25,
  prefix: 'auth',
});

router.post('/register', authLimiter, asyncHandler(registerAccount));
router.post('/login', authLimiter, asyncHandler(loginAccount));
router.get('/nonce', authLimiter, asyncHandler(requestAuthNonce));
router.post('/verify', authLimiter, asyncHandler(verifyWalletSignature));
router.post('/link-wallet', authLimiter, requireAuth, asyncHandler(linkWalletToAccount));
router.get('/me', requireAuth, asyncHandler(getCurrentUser));
router.patch('/profile', requireAuth, asyncHandler(updateProfile));

export default router;
