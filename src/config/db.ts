import mongoose from 'mongoose';
import { config } from './env';
import { User } from '../models/User.model';

const ensureUserEmailIndex = async (): Promise<void> => {
  await User.init();
  const indexes = await User.collection.indexes();
  const emailIndex = indexes.find((index) => index.name === 'email_1');

  if (emailIndex && (emailIndex.unique || !emailIndex.partialFilterExpression)) {
    await User.collection.dropIndex('email_1');
  }

  const refreshedIndexes = await User.collection.indexes();
  const hasNonEmptyEmailIndex = refreshedIndexes.some((index) => index.name === 'email_unique_non_empty');
  if (!hasNonEmptyEmailIndex) {
    await User.collection.createIndex(
      { email: 1 },
      {
        name: 'email_unique_non_empty',
        unique: true,
        partialFilterExpression: { email: { $type: 'string', $gt: '' } },
      }
    );
  }
};

export const connectDB = async (): Promise<void> => {
  if (!config.mongoUri) throw new Error('MONGO_URI is required');
  const production = config.nodeEnv === 'production';
  if (!production && !/^mongodb:\/\/(?:[^/@]+@)?(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/(?:[a-z0-9_-]+)(?:\?|$)/i.test(config.mongoUri)) {
    throw new Error('Development and test require an explicitly named MongoDB database on loopback');
  }
  const conn = await mongoose.connect(config.mongoUri, production ? { autoIndex: false, autoCreate: false } : { directConnection: true }).catch(() => {
    throw new Error('MongoDB connection failed');
  });
  if (!production) await ensureUserEmailIndex();
  console.log(`✅ MongoDB Connected: ${conn.connection.host}`);
};
