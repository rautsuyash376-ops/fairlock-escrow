import { Router } from 'express';
import {
  getBlockchainDetails,
  getPublicSummary,
  registerActiveContract,
} from '../controllers/statsController.ts';
import { asyncHandler, optionalAuth, requireAuth } from '../middleware/auth.ts';

const router = Router();

router.get('/blockchain', optionalAuth, asyncHandler(getBlockchainDetails));
router.get('/summary', asyncHandler(getPublicSummary));
router.post('/contract', requireAuth, asyncHandler(registerActiveContract));

export default router;
