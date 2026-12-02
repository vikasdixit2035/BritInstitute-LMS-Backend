import mongoose, { Schema, Types } from 'mongoose';

export type ResourceKind = 'study-material' | 'project';

interface IResourceAccess {
  _id: string;
  kind: ResourceKind;
  resource: Types.ObjectId;
  student: Types.ObjectId;
  firstOpenedAt?: Date;
  firstDownloadedAt?: Date;
}

const resourceAccessSchema = new Schema<IResourceAccess>({
  _id: { type: String, required: true },
  kind: { type: String, enum: ['study-material', 'project'], required: true },
  resource: { type: Schema.Types.ObjectId, required: true },
  student: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  firstOpenedAt: Date,
  firstDownloadedAt: Date,
}, { versionKey: false });

resourceAccessSchema.index({ kind: 1, resource: 1, student: 1 });

export const ResourceAccess = mongoose.model<IResourceAccess>('ResourceAccess', resourceAccessSchema);
