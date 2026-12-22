import { Router } from 'express';
import {
  adminVerifyDeal,
  approveWork,
  cancelDeal,
  createDeal,
  getDealById,
  getDealMessages,
  joinDeal,
  listDeals,
  lockDeal,
  postDealMessage,
  submitWork,
  triggerCharityTimeout,
} from '../controllers/dealController.ts';
import { asyncHandler, optionalAuth, requireAuth } from '../middleware/auth.ts';

const router = Router();

router.get('/', optionalAuth, asyncHandler(listDeals));
router.post('/', requireAuth, asyncHandler(createDeal));
router.get('/:id', optionalAuth, asyncHandler(getDealById));
router.patch('/:id/cancel', requireAuth, asyncHandler(cancelDeal));
router.patch('/:id/lock', requireAuth, asyncHandler(lockDeal));
router.patch('/:id/admin-verify', requireAuth, asyncHandler(adminVerifyDeal));
router.patch('/:id/join', requireAuth, asyncHandler(joinDeal));
router.patch('/:id/submit', requireAuth, asyncHandler(submitWork));
router.patch('/:id/approve', requireAuth, asyncHandler(approveWork));
router.patch('/:id/charity', requireAuth, asyncHandler(triggerCharityTimeout));
router.get('/:id/messages', requireAuth, asyncHandler(getDealMessages));
router.post('/:id/messages', requireAuth, asyncHandler(postDealMessage));

export default router;
