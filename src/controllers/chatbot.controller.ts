
import { Request, Response } from 'express';

import {
  generateChatbotReply,
} from '../services/chatbot.service';

import type {
  ChatMessage,
} from '../services/chatbot.service';

export const askChatbot = async (
  req: Request,
  res: Response
): Promise<void> => {

  try {

    const {
      message,
      history = [],
    } = req.body || {};

    // Validate the student's message
    if (
      typeof message !== 'string' ||
      !message.trim() ||
      message.length > 1600
    ) {
      res.status(400).json({
        success: false,
        message: 'Please enter a valid question.',
      });

      return;
    }

    // Validate previous conversation
    const safeHistory: ChatMessage[] = Array.isArray(history)
      ? history
          .filter(
            (item: any) =>
              item &&
              (
                item.role === 'user' ||
                item.role === 'assistant'
              ) &&
              typeof item.content === 'string'
          )
          .slice(-10)
          .map(
            (item: any): ChatMessage => ({
              role: item.role,
              content: item.content.slice(0, 1500),
            })
          )
      : [];

    // Generate chatbot response
    const result = generateChatbotReply(
      message,
      safeHistory
    );

    // Send response to frontend
    res.status(200).json({
      success: true,
      reply: result.reply,
      category: result.category,
      needsHumanSupport: result.needsHumanSupport,
      resolved: result.resolved,
    });

  } catch (error) {

    console.error('Chatbot error:', error);

    res.status(500).json({
      success: false,
      message: 'Unable to process your request.',
    });
  }
};
