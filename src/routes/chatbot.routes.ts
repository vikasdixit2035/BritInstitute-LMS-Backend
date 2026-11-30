
import { Router } from 'express';

import {
  protect,
} from '../middleware/auth.middleware';

import {
  askChatbot,
} from '../controllers/chatbot.controller';

const router = Router();

// Student chatbot API
router.post('/ask', protect, askChatbot);

export default router;
