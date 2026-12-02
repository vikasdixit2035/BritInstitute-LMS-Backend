import { Types } from 'mongoose';
import { ResourceAccess, ResourceKind } from '../models/ResourceAccess.model';

type AccessTimestamps = {
  firstOpenedAt?: Date;
  firstDownloadedAt?: Date;
};

const accessId = (kind: ResourceKind, resource: Types.ObjectId, student: string) =>
  `${kind}:${resource}:${student}`;

export const accessTimestamps = (access?: AccessTimestamps) => ({
  firstOpenedAt: access?.firstOpenedAt ?? null,
  firstDownloadedAt: access?.firstDownloadedAt ?? null,
});

export const recordResourceAccess = async (
  kind: ResourceKind, resource: Types.ObjectId, student: string, action: 'open' | 'download',
) => {
  const field = action === 'open' ? 'firstOpenedAt' : 'firstDownloadedAt';
  const access = await ResourceAccess.findOneAndUpdate(
    { _id: accessId(kind, resource, student) },
    { $setOnInsert: { kind, resource, student }, $min: { [field]: new Date() } },
    { upsert: true, new: true },
  ).lean();
  return accessTimestamps(access);
};

export const addLearnerAccess = async <T extends { _id: Types.ObjectId }>(
  kind: ResourceKind, resources: T[], student: string,
) => {
  if (!resources.length) return [];
  const records = await ResourceAccess.find({
    _id: { $in: resources.map((resource) => accessId(kind, resource._id, student)) },
  }).select('firstOpenedAt firstDownloadedAt').lean();
  const byId = new Map(records.map((record) => [record._id, record]));
  return resources.map((resource) => ({
    ...resource,
    access: accessTimestamps(byId.get(accessId(kind, resource._id, student))),
  }));
};
