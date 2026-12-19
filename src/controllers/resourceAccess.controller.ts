import { loadAccess } from '../services/learnerAccess';
import { Response } from 'express';
import { isObjectIdOrHexString } from 'mongoose';
import { AuthRequest } from '../middleware/auth.middleware';
import { Batch } from '../models/Batch.model';
import { Project } from '../models/Project.model';
import { ResourceAccess, ResourceKind } from '../models/ResourceAccess.model';
import { StudyMaterial } from '../models/StudyMaterial.model';
import { User } from '../models/User.model';
import { accessTimestamps, recordResourceAccess } from '../services/resourceAccess.service';

const findResource = (kind: ResourceKind, id: string) => kind === 'project'
  ? Project.findById(id).select('batch resourceType resourceUrl').lean().exec()
  : StudyMaterial.findById(id).select('batch materialUrl').lean().exec();

export const recordLinkOpen = (kind: ResourceKind) => async (req: AuthRequest, res: Response): Promise<void> => {
  if (!isObjectIdOrHexString(req.params.id)) {
    res.status(400).json({ success: false, message: 'Invalid resource ID' });
    return;
  }

  try {
    const resource = await findResource(kind, req.params.id);
    if (resource == null) {
      res.status(404).json({ success: false, message: 'Resource not found' });
      return;
    }

    const student = req.user!.id;
    if (!(await loadAccess(student)).allows(resource.batch, kind === 'project' ? 'resources' : 'materials') || !(await Batch.exists({ _id: resource.batch, students: student, isActive: true }))) {
      res.status(403).json({ success: false, message: 'You do not have access to this resource' });
      return;
    }

    const resourceUrl = 'materialUrl' in resource ? resource.materialUrl : resource.resourceUrl;
    if (!resourceUrl || ('resourceType' in resource && resource.resourceType === 'zip')) {
      res.status(400).json({ success: false, message: 'This resource has no link to open' });
      return;
    }

    const access = await recordResourceAccess(kind, resource._id, student, 'open');
    res.json({ success: true, access });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to record resource access' });
  }
};

export const getResourceAccessReport = (kind: ResourceKind) => async (req: AuthRequest, res: Response): Promise<void> => {
  if (!isObjectIdOrHexString(req.params.id)) {
    res.status(400).json({ success: false, message: 'Invalid resource ID' });
    return;
  }

  try {
    const resource = await findResource(kind, req.params.id);
    const batch = resource && await Batch.findById(resource.batch).select('students').lean();
    if (!resource || !batch) {
      res.status(404).json({ success: false, message: 'Resource or batch not found' });
      return;
    }

    const [students, records] = await Promise.all([
      User.find({ _id: { $in: batch.students }, role: 'student' }).select('name username').sort({ name: 1, username: 1 }).lean(),
      ResourceAccess.find({ kind, resource: resource._id, student: { $in: batch.students } })
        .select('student firstOpenedAt firstDownloadedAt').lean(),
    ]);
    const byStudent = new Map(records.map((record) => [String(record.student), record]));
    res.set('Cache-Control', 'private, no-store').json({
      success: true,
      learners: students.map((student) => ({
        _id: student._id,
        name: student.name,
        username: student.username,
        ...accessTimestamps(byStudent.get(String(student._id))),
      })),
    });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load the access report' });
  }
};
