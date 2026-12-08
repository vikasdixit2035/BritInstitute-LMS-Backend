import { LiveClass } from '../models/LiveClass.model';
import { RecordedLecture } from '../models/RecordedLecture.model';

// Existing references remain resolvable by historical reports.
export const archiveLiveClass = async (id: string): Promise<boolean> => {
  const cls = await LiveClass.findOneAndUpdate(
    { _id: id, status: { $ne: 'live' } },
    { $set: { archivedAt: new Date() } },
    { new: true }
  );
  if (!cls) return false;
  if (cls.status === 'scheduled') {
    await LiveClass.updateOne({ _id: id, status: 'scheduled', archivedAt: { $exists: true } }, {
      $set: { status: 'cancelled' },
    });
    await RecordedLecture.updateOne({ liveClass: id }, { $set: { archivedAt: new Date() } });
  }
  return true;
};
