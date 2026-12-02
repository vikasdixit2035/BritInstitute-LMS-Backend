import { Router } from 'express';
import { authorize, protect } from '../middleware/auth.middleware';
import { getResourceAccessReport, recordLinkOpen } from '../controllers/resourceAccess.controller';
import { adminOnly } from '../middleware/admin.middleware';
import {
  createStudyMaterial,
  deleteStudyMaterial,
  getStudyMaterials,
  updateStudyMaterial,
} from '../controllers/studyMaterial.controller';

const router = Router();

router.get('/', protect, getStudyMaterials);
router.get('/:id/access', protect, adminOnly, getResourceAccessReport('study-material'));
router.post('/:id/access', protect, authorize(['student']), recordLinkOpen('study-material'));
router.post('/', protect, adminOnly, createStudyMaterial);
router.put('/:id', protect, adminOnly, updateStudyMaterial);
router.delete('/:id', protect, adminOnly, deleteStudyMaterial);

export default router;
